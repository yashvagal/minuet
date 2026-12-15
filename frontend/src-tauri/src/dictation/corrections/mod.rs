//! Learn from corrections made where the text landed (Windows): for 30 seconds after a dictation is pasted,
//! Minuet re-reads that text field through UI Automation, and if you replace a word it wrote, it checks the
//! fix against the dictation's audio and offers to add the word to your dictionary. Only the pasted span is
//! compared (short anchors around it are kept in memory for the watch), password fields are never read, and
//! nothing is saved unless you click Add. The detection logic is Utter's (MIT); see each file's header.

// The watch itself only runs on Windows; elsewhere the logic is compiled for its tests.
#![cfg_attr(not(target_os = "windows"), allow(dead_code, unused_imports))]

mod diff;
mod edges;
mod judge;
mod session;
mod sound;
mod span;
#[cfg(target_os = "windows")]
mod uia;
pub mod watch;

pub use diff::Correction;
