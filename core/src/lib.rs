// SPDX-License-Identifier: MPL-2.0
//! Wayfinch's shared, engine-independent browser core.

pub mod appearance;
#[cfg(feature = "blocking")]
pub mod blocking;
pub mod identity;
pub mod modules;
mod preferences;
#[cfg(feature = "recall")]
pub mod recall;
#[cfg(feature = "scripts")]
pub mod scripts;
#[cfg(feature = "vault")]
pub mod vault;
mod web;
