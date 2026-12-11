---
type: object
cluster: data
universe: live
status: verified
verified: 2026-12-11 @ 6aa00db
entity: frontend/src-tauri/migrations/20251105120000_add_pro_license_custom_openai.sql:9
description: "Table licensing: license_key, encrypted_key, signature_hash, activation_date, expiry_date, soft_expiry_date"
---

# licensing

Table licensing: license_key, encrypted_key, signature_hash, activation_date, expiry_date, soft_expiry_date.

## Why this shape

Drop and recreate licensing table with RSA structure Keyed by primary key (license_key), so a second row with the same key is refused.

## Shape

- Columns: `license_key`, `encrypted_key`, `signature_hash`, `activation_date`, `expiry_date`, `soft_expiry_date`, `max_activation_time`, `duration`, `generated_on`, `is_soft_expired`, `grace_period (added later)`

Citations: `frontend/src-tauri/migrations/20251105120000_add_pro_license_custom_openai.sql:9`

## Connected to

- **written by:** nothing found by SQL text (0 files)
- **read by:** nothing found by SQL text (0 files)
- **other mentions** (database functions, names in code): `frontend/src-tauri/migrations/20251110000000_add_grace_period_to_licensing.sql:1`

## If you change this

- **Hits:** no writers found; readers none found
- **Does not hit:** tables not named in those queries.

## See

- Source: `frontend/src-tauri/migrations/20251105120000_add_pro_license_custom_openai.sql`
