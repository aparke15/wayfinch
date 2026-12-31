// SPDX-License-Identifier: MPL-2.0
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;

[assembly: AssemblyTitle("Wayfinch Development Setup")]
[assembly: AssemblyProduct("Wayfinch Development")]
[assembly: AssemblyVersion("0.1.0.0")]
// distribute.py stamps the file and product versions from the release.
[assembly: ComVisible(false)]
// csc does not add this; without it the runtime applies .NET 4.0 compatibility behaviour.
[assembly: TargetFramework(".NETFramework,Version=v4.8", FrameworkDisplayName = ".NET Framework 4.8")]
// Never load native libraries from the folder setup was downloaded to.
[assembly: DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
