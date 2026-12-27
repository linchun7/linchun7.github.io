"""Strict live-source candidate checks against configured markets and prior history.

A valid update keeps every accepted change for configured markets and appends
new observations. Rebuild that exact transition from the trusted baseline;
removing configured markets is the only allowed history scope reduction.
"""
from __future__ import annotations

import pipeline as p


def validate_live_candidate(baseline: dict, candidate: dict, config: list) -> dict:
    p.validate(baseline)
    p.validate(candidate)
    if any(market['status'] != 'verified' for market in candidate['markets']):
        raise ValueError('live markets not fully verified: ' + p.source_summary(candidate['markets']))
    if any(market['last_verified_at'] != candidate['generated_at'] for market in candidate['markets']):
        raise ValueError('live verification time does not match candidate generation')
    if not candidate['fx'] or candidate['fx']['fallback']:
        raise ValueError('live FX is not newly verified')

    new_markets = p.validate_country_transition(baseline, candidate, config)

    return {
        'verified_markets': len(candidate['markets']),
        'generated_at': candidate['generated_at'],
        'fx_updated_at': candidate['fx']['updated_at'],
        'data_revision': candidate['revision'],
        'price_date_label': p.price_date_label(candidate),
        'history_transition_validated': True,
        'retained_changes': len(candidate['changes']),
        'pruned_changes': 0,
        'new_markets': sorted(new_markets),
    }
