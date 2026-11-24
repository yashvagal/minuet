//! Granola-style helpers for the notes UI: one prompt-in, text-out call that uses the same model the
//! user picked for summaries (Ask Minuet, recipes, agents, briefs), and a small HTTPS fetch for calendar
//! feeds (Calla and iCal links), which the webview can't reach because those servers send no CORS headers.

pub mod audit;
pub mod commands;

pub use audit::{audit_export_csv, audit_list, audit_record};
pub use commands::*;
