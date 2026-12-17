//! # prismatik-prismatik-indicator-core
//!
//! Layer 2 — Domain
//!
//! Spec: DOCS/spec/CRATE_ARCHITECTURE.md
//! Status: PARTIAL — indicator contracts.

#![forbid(unsafe_code)]
#![warn(missing_docs, missing_debug_implementations)]

pub use conformance::{run_case, ConformanceCase, NUMERICAL_TOLERANCE};
pub use golden_vectors::GoldenVector;
pub use indicator::{Bar, Indicator, IndicatorDescriptor, IndicatorError, WarmupBehavior};
pub use native_indicators::{
    EmaIndicator, MacdLineIndicator, RsiIndicator, SmaIndicator, StdDevIndicator,
};
pub use registry::{IndicatorRegistry, NativeIndicatorKind};
pub use sampler::{BarInterval, BarSampler};

pub mod conformance;
pub mod external_indicator;
pub mod golden_vectors;
pub mod indicator;
pub mod native_indicators;
pub mod registry;
pub mod sampler;
pub mod yata_adapter;
