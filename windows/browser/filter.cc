// SPDX-License-Identifier: MPL-2.0
#include "wayfinch/hooks.h"

#include <optional>
#include <string>
#include <utility>

#include "base/functional/bind.h"
#include "base/functional/callback.h"
#include "base/memory/ref_counted.h"
#include "base/memory/self_deleting.h"
#include "base/memory/weak_ptr.h"
#include "mojo/public/cpp/bindings/receiver.h"
#include "mojo/public/cpp/bindings/remote.h"
#include "net/base/isolation_info.h"
#include "net/base/net_errors.h"
#include "net/url_request/redirect_info.h"
#include "services/network/public/cpp/resource_request.h"
#include "services/network/public/cpp/self_deleting_url_loader_factory.h"
#include "services/network/public/cpp/url_loader_completion_status.h"
#include "services/network/public/cpp/url_loader_factory_builder.h"
#include "services/network/public/mojom/early_hints.mojom.h"
#include "services/network/public/mojom/url_loader.mojom.h"
#include "services/network/public/mojom/url_loader_factory.mojom.h"
#include "services/network/public/mojom/url_response_head.mojom.h"
#include "third_party/blink/public/mojom/loader/resource_load_info.mojom-shared.h"
#include "url/gurl.h"
#include "url/origin.h"
#include "wayfinch/profile.h"

namespace wayfinch {
namespace {
using Destination = network::mojom::RequestDestination;
using Factory = network::mojom::URLLoaderFactory;
using Loader = mojo::PendingReceiver<network::mojom::URLLoader>;
using Client = mojo::PendingRemote<network::mojom::URLLoaderClient>;
using Annotation = net::MutableNetworkTrafficAnnotationTag;
using Headers = network::HttpRequestHeadersUpdateParams;
// Shared so a request can still start if its factory's last receiver goes away
// while the engine is deciding.
using Target = base::RefCountedData<mojo::Remote<Factory>>;

const char* Kind(const network::ResourceRequest& request) {
  switch (request.destination) {
    case Destination::kFrame:
    case Destination::kIframe:
    case Destination::kFencedframe:
      return "sub_frame";
    case Destination::kScript:
    case Destination::kWorker:
    case Destination::kSharedWorker:
    case Destination::kServiceWorker:
    case Destination::kAudioWorklet:
    case Destination::kPaintWorklet:
      return "script";
    case Destination::kStyle:
      return "stylesheet";
    case Destination::kImage:
      return "image";
    case Destination::kFont:
      return "font";
    case Destination::kAudio:
    case Destination::kVideo:
      return "media";
    case Destination::kEmbed:
    case Destination::kObject:
      return "object";
    case Destination::kEmpty:
      // sendBeacon and <a ping> have no destination either. Only the older
      // resource type tells them apart from fetch and XMLHttpRequest.
      return request.resource_type ==
                     static_cast<int>(blink::mojom::ResourceType::kPing)
                 ? "ping"
                 : "xmlhttprequest";
    default:
      return "other";
  }
}

// Returns an empty string for contexts without a web top frame.
std::string TopFrame(const net::IsolationInfo& isolation) {
  const auto& top = isolation.top_frame_origin();
  if (!top || top->opaque() || !top->GetURL().SchemeIsHTTPOrHTTPS()) {
    return {};
  }
  return top->GetURL().spec();
}

// Carries one request between its client and the next factory, so that every
// address it is about to contact gets a verdict. Owns itself and goes away when
// either side finishes. Response bodies stay in their own data pipe.
class Request : public network::mojom::URLLoader,
                public network::mojom::URLLoaderClient,
                public base::SelfDeleting {
 public:
  Request(base::WeakPtr<Profile> profile,
          std::string top,
          const network::ResourceRequest& request,
          Client client,
          base::SelfDeletingPassKey key)
      : base::SelfDeleting(key),
        profile_(std::move(profile)),
        top_(std::move(top)),
        kind_(Kind(request)),
        method_(request.method),
        client_(std::move(client)) {
    client_.set_disconnect_handler(
        base::BindOnce(&Request::Delete, weak_factory_.GetWeakPtr()));
  }

  void Start(scoped_refptr<Target> target,
             Loader loader,
             int32_t id,
             uint32_t options,
             const network::ResourceRequest& request,
             const Annotation& tag) {
    // Keep the actual request (including headers and body) on this sequence.
    // The optional engine only receives the four fields needed for a verdict.
    Check(request.url,
          base::BindOnce(&Request::Started, weak_factory_.GetWeakPtr(),
                         std::move(target), std::move(loader), id, options,
                         request, tag));
  }

 private:
  ~Request() override = default;
  void Delete() { delete this; }

  void Check(const GURL& url, base::OnceCallback<void(bool)> done) {
    if (!profile_ || !profile_->MayBlock() || !url.SchemeIsHTTPOrHTTPS()) {
      std::move(done).Run(false);
      return;
    }
    profile_->Check(url.spec(), top_, kind_, method_, std::move(done));
  }

  // Blocking may have been turned off while the verdict was on its way.
  bool Refused(bool blocked) const {
    return blocked && profile_ && profile_->MayBlock();
  }

  void Fail(int error) {
    client_->OnComplete(network::URLLoaderCompletionStatus(error));
    Delete();
  }

  void Started(scoped_refptr<Target> target,
               Loader loader,
               int32_t id,
               uint32_t options,
               const network::ResourceRequest& request,
               const Annotation& tag,
               bool blocked) {
    if (Refused(blocked)) {
      Fail(net::ERR_BLOCKED_BY_CLIENT);
      return;
    }
    // Messages such as priority changes wait in the pipe until this point.
    loader_.Bind(std::move(loader));
    loader_.set_disconnect_with_reason_handler(
        base::BindOnce(&Request::LoaderClosed, weak_factory_.GetWeakPtr()));
    target->data->CreateLoaderAndStart(
        target_loader_.BindNewPipeAndPassReceiver(), id, options, request,
        target_client_.BindNewPipeAndPassRemote(), tag);
    target_client_.set_disconnect_handler(
        base::BindOnce(&Request::Delete, weak_factory_.GetWeakPtr()));
  }

  // Later proxies use the reason to tell a redirect that restarts with a new
  // loader from a cancellation.
  void LoaderClosed(uint32_t reason, const std::string& description) {
    target_loader_.ResetWithReason(reason, description);
    Delete();
  }

  void Redirected(Headers headers,
                  const std::optional<GURL>& new_url,
                  bool blocked) {
    if (Refused(blocked)) {
      Fail(net::ERR_BLOCKED_BY_CLIENT);
      return;
    }
    target_loader_->FollowRedirect(std::move(headers), new_url);
  }

  // network::mojom::URLLoader:
  void FollowRedirect(Headers headers,
                      const std::optional<GURL>& new_url) override {
    // Each redirect can be followed once. Clearing it before the check stops a
    // second message from swapping the address during a pending verdict.
    std::optional<GURL> redirect = std::exchange(redirect_, std::nullopt);
    if (!redirect) {
      Fail(net::ERR_FAILED);
      return;
    }
    // A client may only adjust the address within its origin. Later proxies
    // would report a violation against the browser, which now sends the
    // message.
    if (new_url &&
        (!new_url->is_valid() || !url::IsSameOriginWith(*new_url, *redirect) ||
         new_url->has_username() || new_url->has_password())) {
      Fail(net::ERR_INVALID_ARGUMENT);
      return;
    }
    // Check here rather than in OnReceiveRedirect. This is the address that
    // will be contacted, and a manual redirect never gets this far.
    Check(new_url ? *new_url : *redirect,
          base::BindOnce(&Request::Redirected, weak_factory_.GetWeakPtr(),
                         std::move(headers), new_url));
  }
  void SetPriority(net::RequestPriority priority, int32_t intra) override {
    target_loader_->SetPriority(priority, intra);
  }

  // network::mojom::URLLoaderClient:
  void OnReceiveEarlyHints(network::mojom::EarlyHintsPtr hints) override {
    client_->OnReceiveEarlyHints(std::move(hints));
  }
  void OnReceiveResponse(
      network::mojom::URLResponseHeadPtr head,
      mojo::ScopedDataPipeConsumerHandle body,
      std::optional<mojo_base::BigBuffer> cached_metadata) override {
    client_->OnReceiveResponse(std::move(head), std::move(body),
                               std::move(cached_metadata));
  }
  void OnReceiveRedirect(const net::RedirectInfo& info,
                         network::mojom::URLResponseHeadPtr head) override {
    redirect_ = info.new_url;
    method_ = info.new_method;
    client_->OnReceiveRedirect(info, std::move(head));
  }
  void OnUploadProgress(int64_t position,
                        int64_t total,
                        OnUploadProgressCallback done) override {
    client_->OnUploadProgress(position, total, std::move(done));
  }
  void OnTransferSizeUpdated(int32_t difference) override {
    client_->OnTransferSizeUpdated(difference);
  }
  void OnComplete(const network::URLLoaderCompletionStatus& status) override {
    client_->OnComplete(status);
    Delete();
  }

  base::WeakPtr<Profile> profile_;
  const std::string top_;
  const char* const kind_;
  std::string method_;
  // Set while the client decides whether to follow a redirect.
  std::optional<GURL> redirect_;
  mojo::Remote<network::mojom::URLLoaderClient> client_;
  mojo::Receiver<network::mojom::URLLoader> loader_{this};
  mojo::Remote<network::mojom::URLLoader> target_loader_;
  // Closes before client_, which may hold unanswered upload callbacks.
  mojo::Receiver<network::mojom::URLLoaderClient> target_client_{this};
  base::WeakPtrFactory<Request> weak_factory_{this};
};

class Filter : public network::SelfDeletingURLLoaderFactory {
 public:
  Filter(base::WeakPtr<Profile> profile,
         std::string top,
         mojo::PendingReceiver<Factory> receiver,
         mojo::PendingRemote<Factory> target,
         base::SelfDeletingPassKey key)
      : network::SelfDeletingURLLoaderFactory(std::move(receiver), key),
        profile_(std::move(profile)),
        top_(std::move(top)),
        target_(
            base::MakeRefCounted<Target>(std::in_place, std::move(target))) {
    target_->data.set_disconnect_handler(
        base::BindOnce(&Filter::Disconnect, weak_factory_.GetWeakPtr()));
  }

  void CreateLoaderAndStart(Loader loader,
                            int32_t id,
                            uint32_t options,
                            const network::ResourceRequest& request,
                            Client client,
                            const Annotation& tag) override {
    std::string top = Top(request);
    if (top.empty() || !profile_ || !profile_->MayBlock() ||
        !request.url.SchemeIsHTTPOrHTTPS() ||
        request.destination == Destination::kDocument) {
      target_->data->CreateLoaderAndStart(std::move(loader), id, options,
                                          request, std::move(client), tag);
      return;
    }
    base::MakeSelfDeleting<Request>(profile_, std::move(top), request,
                                    std::move(client))
        ->Start(target_, std::move(loader), id, options, request, tag);
  }

 private:
  ~Filter() override = default;
  void Disconnect() { DisconnectReceiversAndDestroy(); }

  std::string Top(const network::ResourceRequest& request) const {
    // A context fixed by the browser always wins over the request.
    if (!top_.empty() || !request.trusted_params) {
      return top_;
    }
    // Frame navigations share a factory without a context and carry their own.
    // Other trusted requests, such as worker scripts, may only have the site of
    // the top frame here. Leave them alone instead of guessing its origin.
    const auto& isolation = request.trusted_params->isolation_info;
    return isolation.request_type() ==
                   net::IsolationInfo::RequestType::kSubFrame
               ? TopFrame(isolation)
               : std::string();
  }

  base::WeakPtr<Profile> profile_;
  // Empty if the factory has no fixed context.
  const std::string top_;
  scoped_refptr<Target> target_;
  base::WeakPtrFactory<Filter> weak_factory_{this};
};
}  // namespace

void MaybeFilter(content::BrowserContext* context,
                 const net::IsolationInfo& isolation,
                 network::URLLoaderFactoryBuilder& builder) {
  // Use the browser's top frame, including for requests from subframes. Only an
  // empty context can be filled in later by a trusted request.
  std::string top = TopFrame(isolation);
  if (top.empty() && !isolation.IsEmpty()) {
    return;
  }
  auto profile = Profile::For(context);
  if (!profile || !profile->MayBlock()) {
    return;
  }
  auto [receiver, remote] = builder.Append();
  base::MakeSelfDeleting<Filter>(std::move(profile), std::move(top),
                                 std::move(receiver), std::move(remote));
}
}  // namespace wayfinch
