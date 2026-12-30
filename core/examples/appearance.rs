// SPDX-License-Identifier: MPL-2.0
//! Read the saved choice, or save one after validating the entire command.

use std::{env, error::Error, path::PathBuf};
use wayfinch_core::appearance::{Appearance, Mode, Palette};

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = env::args_os().skip(1);
    let profile = PathBuf::from(
        args.next()
            .ok_or("usage: appearance PROFILE [PALETTE system|light|dark]")?,
    );
    let choice = match (args.next(), args.next(), args.next()) {
        (None, None, None) => Appearance::load(&profile)?,
        (Some(palette), Some(mode), None) => {
            let name = palette.to_str().ok_or("invalid palette name")?;
            let palette = Palette::ALL
                .into_iter()
                .find(|p| format!("{p:?}").eq_ignore_ascii_case(name))
                .ok_or("unknown palette")?;
            let mode = match mode.to_str() {
                Some("system") => Mode::System,
                Some("dark") => Mode::Dark,
                Some("light") => Mode::Light,
                _ => return Err("expected system, light or dark".into()),
            };
            let choice = Appearance { palette, mode };
            choice.save(&profile)?;
            choice
        }
        _ => return Err("usage: appearance PROFILE [PALETTE system|light|dark]".into()),
    };
    println!("{}", serde_json::to_string_pretty(&choice)?);
    println!("Light OS: {}", choice.resolve(false).lockup);
    println!("Dark OS:  {}", choice.resolve(true).lockup);
    Ok(())
}
