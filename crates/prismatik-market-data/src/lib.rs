//! # prismatik-market-data
//!
//! Layer 2 — Domain.
//!
//! Spec: `DOCS/spec/CRATE_ARCHITECTURE.md`.
//! Status: market-data contracts + live provider adapters.

#![forbid(unsafe_code)]
#![warn(missing_docs, missing_debug_implementations)]

pub use chain::{AgreementPolicy, DivergenceAction, FailoverTrigger, ProviderChain};
pub use corpus::{
    AcquisitionMethod, AppendOutcome, CorpusError, IngestManifestId, Observation, ObservationDraft,
    ObservationId, ObservationLog, PayloadRetention, PermittedMetadata, PermittedMetadataField,
    RedistributionPolicy, RetrievalAttemptId, SourceId, SourcePolicy, SourcePolicyRegistry,
    SourcePolicyVersion, TemporalAnomaly,
};
pub use evidence::{BlindSpot, Concludes, EvidenceError, EvidenceRef};
/// Budget-side entitlement key (rate-budget permit), kept distinct from the
/// provider-account [`Entitlement`](crate::provider::Entitlement).
pub use governor::Entitlement as BudgetEntitlement;
pub use governor::{
    AdmissionDecision, BudgetGovernor, BudgetState, GcraBudgetGovernor, GovernorQuota, Permit,
    PriorityClass,
};
pub use lineage::{Lineage, TransformId};
pub use provider::{
    Capability, Entitlement, EntitlementSet, HealthStatus, Provider, ProviderCapabilities,
    ProviderHealth,
};
pub use request::{CostUnits, EndpointId, ProviderRequest, ProviderResponse};

pub mod chain;
pub mod corpus;
pub mod evidence;
pub mod governor;
pub mod ingest;
pub mod lineage;
pub mod provider;
pub mod request;

pub mod adapters;
pub mod cassette;
pub mod chain_exec;
pub mod http;
pub mod types;

pub use cassette::{CassetteExchange, CassetteTransport};
