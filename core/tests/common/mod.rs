// SPDX-License-Identifier: MPL-2.0
use wayfinch_core::identity::{Frame, Navigation, Origin};

pub fn frame() -> Frame {
    let origin = Origin::from_serialized("https://login.example").unwrap();
    Frame {
        navigation: Navigation {
            profile: 5,
            tab: 21,
            top_document: 1,
            top_origin: Some(origin.clone()),
            private: false,
        },
        process: 1,
        frame: 2,
        document: 3,
        origin: Some(origin),
    }
}
