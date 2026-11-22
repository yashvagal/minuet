//! Connections: send finished meetings to Cairn, and to Minuet Sync so Claude can read them through Minuet's connector.

pub mod commands;
pub mod logic;

pub use commands::*;
