//! One immutable segment per decision. Publish a synced file by hard-linking
//! it into the next slot without replacement. Concurrent writers race for
//! that slot, never an overwrite. No lock survives a crashed process.

use super::*;
use prismatik_audit::{
    hash_children, hash_leaf, Actor, AuditAction, AuditEntry, Outcome, RedactedJson, SubjectRef,
};
use std::fs::{self, File, OpenOptions};
use std::io::ErrorKind;
use time::OffsetDateTime;

const LIMIT: usize = 100_000;
const GENESIS: [u8; 32] = [0; 32];

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Event {
    Receipt(Box<Receipt>),
    Risk(risk::Change),
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Segment {
    // Flattening the externally tagged event preserves the original
    // {"receipt": ...} bytes and therefore all existing Merkle roots.
    #[serde(flatten)]
    event: Event,
    pub(super) commitment: ContentHash,
    previous: ContentHash,
    root: ContentHash,
}

impl Segment {
    fn apply(&self, account: &mut Account) -> Result<()> {
        match &self.event {
            Event::Receipt(r) => account.apply(r),
            Event::Risk(change) => account.risk.update(change),
        }
    }

    // The approval and its outcome share one atomic audit leaf. No independent
    // balance file or mutable projection can disagree with the journal.
    pub(super) fn entry(&self) -> Result<AuditEntry> {
        let (at, kind, key, decision, outcome, payload) = match &self.event {
            Event::Receipt(r) => (
                r.at,
                "paper-decision-v1",
                r.meta.id.clone(),
                if r.status == Status::Declined {
                    "decline"
                } else {
                    "approve"
                },
                if r.status == Status::Filled {
                    Outcome::Allowed
                } else {
                    Outcome::Denied
                },
                serde_json::to_vec(r),
            ),
            Event::Risk(change) => (
                change.at,
                "paper-risk-v1",
                "account".into(),
                "configure",
                Outcome::Allowed,
                serde_json::to_vec(change),
            ),
        };
        if !(1..=MAX_SAFE).contains(&at) {
            return Err("integrity");
        }
        let occurred_at = OffsetDateTime::from_unix_timestamp_nanos(i128::from(at) * 1_000_000)
            .map_err(|_| "integrity")?;
        let mut detail = RedactedJson::default();
        detail.fields.insert("operator".into(), decision.into());
        detail
            .fields
            .insert("commitment".into(), self.commitment.to_string());
        let payload = payload.map_err(|_| "integrity")?;
        Ok(AuditEntry {
            occurred_at,
            actor: Actor::User {
                id: "local-operator".into(),
            },
            action: AuditAction::PortfolioWrite {
                kind: kind.into(),
                payload_hash: ContentHash::from_bytes(&payload),
            },
            subject: SubjectRef::Key { key },
            outcome,
            prev_hash: self.previous,
            detail,
        })
    }
}

pub(super) struct Ledger {
    pub(super) account: Account,
    records: Vec<Segment>,
    by_id: BTreeMap<String, usize>,
    tip: ContentHash,
    // Perfect subtrees, least significant size first. A lone right subtree is
    // promoted unchanged, matching prismatik_audit::InMemoryAuditLedger.
    frontier: Vec<Option<ContentHash>>,
}

impl Ledger {
    pub(super) fn root(&self) -> ContentHash {
        self.frontier
            .iter()
            .flatten()
            .copied()
            .reduce(|right, left| hash_children(&left, &right))
            .unwrap_or_else(|| ContentHash::from(GENESIS))
    }

    pub(super) fn find(&self, id: &str) -> Option<(&Receipt, ContentHash)> {
        let segment = self.records.get(*self.by_id.get(id)?)?;
        match &segment.event {
            Event::Receipt(r) => Some((r, segment.commitment)),
            Event::Risk(_) => None,
        }
    }

    fn advance(&mut self, record: &Segment) -> Result<()> {
        if record.previous != self.tip {
            return Err("integrity");
        }
        if let Event::Receipt(r) = &record.event {
            if !r.meta.valid()
                || self
                    .by_id
                    .insert(r.meta.id.clone(), self.records.len())
                    .is_some()
            {
                return Err("integrity");
            }
        }
        self.tip = hash_leaf(&record.entry()?.leaf_hash().map_err(|_| "integrity")?);
        let mut carry = self.tip;
        for slot in &mut self.frontier {
            match slot.take() {
                Some(left) => carry = hash_children(&left, &carry),
                None => {
                    *slot = Some(carry);
                    return Ok(());
                },
            }
        }
        self.frontier.push(Some(carry));
        Ok(())
    }

    pub(super) fn read(dir: &Path) -> Result<Self> {
        let mut ledger = Ledger {
            account: Account::empty(),
            records: Vec::new(),
            by_id: BTreeMap::new(),
            tip: GENESIS.into(),
            frontier: Vec::new(),
        };
        if !directory(dir, false)? {
            return Ok(ledger);
        }
        let mut count = 0;
        let mut seals = BTreeMap::new();
        for item in fs::read_dir(dir).map_err(|_| "store")? {
            let item = item.map_err(|_| "store")?;
            let name = item.file_name();
            let name = name.to_str().ok_or("integrity")?;
            let Some(suffix) = name.strip_prefix("paper-") else {
                continue;
            };
            let (number, ext) = suffix.split_once('.').ok_or("integrity")?;
            let index: usize = number.parse().map_err(|_| "integrity")?;
            if !(1..=LIMIT).contains(&index) || number != format!("{index:08}") {
                return Err("integrity");
            }
            if ext != "json" {
                let meta = fs::symlink_metadata(item.path()).map_err(|_| "integrity")?;
                if !meta.is_file() || meta.len() != 0 {
                    return Err("integrity");
                }
                let root = ext
                    .strip_suffix(".seal")
                    .filter(|s| hash_text(s))
                    .ok_or("integrity")?;
                if seals.insert(index, root.to_owned()).is_some() {
                    return Err("integrity");
                }
            }
            count = count.max(index);
        }
        for index in 1..=count {
            let path = dir.join(format!("paper-{index:08}.json"));
            let info = fs::symlink_metadata(&path).map_err(|_| "integrity")?;
            if !info.is_file() || info.len() > 4096 {
                return Err("integrity");
            }
            let bytes = fs::read(path).map_err(|_| "integrity")?;
            let record: Segment = serde_json::from_slice(&bytes).map_err(|_| "integrity")?;
            if serde_json::to_vec(&record).map_err(|_| "integrity")? != bytes {
                return Err("integrity");
            }
            ledger.advance(&record)?;
            if record.root != ledger.root()
                || seals
                    .get(&index)
                    .is_some_and(|s| *s != hex::encode(record.root.as_bytes()))
            {
                return Err("integrity");
            }
            record.apply(&mut ledger.account)?;
            ledger.records.push(record);
        }
        Ok(ledger)
    }

    pub(super) fn append(
        &mut self,
        dir: &Path,
        receipt: Receipt,
        commitment: ContentHash,
    ) -> Result<()> {
        self.publish(dir, Event::Receipt(Box::new(receipt)), commitment)
    }

    pub(super) fn configure(
        &mut self,
        dir: &Path,
        change: risk::Change,
        commitment: ContentHash,
    ) -> Result<()> {
        self.publish(dir, Event::Risk(change), commitment)
    }

    fn publish(&mut self, dir: &Path, event: Event, commitment: ContentHash) -> Result<()> {
        let index = self.records.len() + 1;
        if index > LIMIT {
            return Err("store");
        }
        let mut record = Segment {
            event,
            commitment,
            previous: self.tip,
            root: GENESIS.into(),
        };
        self.advance(&record)?;
        record.root = self.root();
        let bytes = serde_json::to_vec(&record).map_err(|_| "store")?;
        directory(dir, true)?;
        let root = hex::encode(record.root.as_bytes());
        let temp = dir.join(format!(".pending-{}-{root}", std::process::id()));
        let mut file = create(&temp).map_err(|e| {
            if e.kind() == ErrorKind::AlreadyExists {
                "busy"
            } else {
                "store"
            }
        })?;
        let published = (|| {
            file.write_all(&bytes)
                .and_then(|_| file.sync_all())
                .map_err(|_| "store")?;
            drop(file);
            let path = dir.join(format!("paper-{index:08}.json"));
            fs::hard_link(&temp, &path).map_err(|e| {
                if e.kind() == ErrorKind::AlreadyExists {
                    "conflict"
                } else {
                    "store"
                }
            })?;
            // Also retain a separate witness to detect loss of the last file.
            // The immutable event is authoritative if interrupted before sealing.
            // This local witness cannot detect replacement of the entire directory.
            let seal = dir.join(format!("paper-{index:08}.{root}.seal"));
            create(&seal)
                .and_then(|f| f.sync_all())
                .map_err(|_| "unknown")?;
            #[cfg(unix)]
            File::open(dir)
                .and_then(|f| f.sync_all())
                .map_err(|_| "unknown")?;
            Ok(())
        })();
        let _ = fs::remove_file(temp);
        published?;
        record.apply(&mut self.account)?;
        self.records.push(record);
        Ok(())
    }

    pub(super) fn reply(
        self,
        receipt: Option<Receipt>,
        duplicate: Option<bool>,
        performance: bool,
        at: i64,
    ) -> Reply {
        Reply {
            root: self.root(),
            count: self.by_id.len(),
            risk: self.account.risk_snapshot(at),
            duplicate,
            receipt,
            cash_cents: self.account.cash,
            realized_cents: self.account.realized,
            fees_cents: self.account.fees,
            positions: self.account.positions.into_values().collect(),
            performance: performance.then(|| {
                self.records
                    .iter()
                    .filter_map(|s| match &s.event {
                        Event::Receipt(r) => Some(PerformanceRow::from(r.as_ref())),
                        Event::Risk(_) => None,
                    })
                    .collect()
            }),
            history: self
                .records
                .into_iter()
                .rev()
                .filter_map(|s| match s.event {
                    Event::Receipt(r) => Some(*r),
                    Event::Risk(_) => None,
                })
                .take(50)
                .collect(),
        }
    }
}

fn create(path: &Path) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.create_new(true).write(true).open(path)
}

// Only the trusted launcher selects a dedicated local path. Windows inherits
// its profile ACL. The operator must provision an owner-only parent directory.
fn directory(dir: &Path, create: bool) -> Result<bool> {
    if !dir.is_absolute()
        || dir.file_name().is_none()
        || dir
            .components()
            .any(|p| matches!(p, std::path::Component::ParentDir))
    {
        return Err("store");
    }
    #[cfg(windows)]
    if !matches!(dir.components().next(), Some(std::path::Component::Prefix(p))
        if matches!(p.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
    {
        return Err("store");
    }
    // In particular, do not follow a redirected ~/.prismatik parent.
    if let Some(parent) = dir.parent() {
        match fs::symlink_metadata(parent) {
            Ok(meta) => {
                if !meta.is_dir() {
                    return Err("store");
                }
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if meta.file_attributes() & 0x400 != 0 {
                        return Err("store");
                    }
                }
            },
            Err(e) if e.kind() == ErrorKind::NotFound => {},
            Err(_) => return Err("store"),
        }
    }
    if create {
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.recursive(true).create(dir).map_err(|_| "store")?;
    }
    let meta = match fs::symlink_metadata(dir) {
        Ok(meta) => meta,
        Err(e) if !create && e.kind() == ErrorKind::NotFound => return Ok(false),
        Err(_) => return Err("store"),
    };
    if !meta.is_dir() {
        return Err("store");
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("store");
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o077 != 0 {
            return Err("store");
        }
    }
    Ok(true)
}
