"""Check against the pinned checkout, even for updates with partial sources."""
import contextlib
import copy
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import minimum_history as mh
import pipeline as p
from test_live_candidate import baseline_fixture, candidate_fixture, configuration
from test_pipeline import revise


class PublicationTransitionTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.output = self.root / 'candidate'
        self.output.mkdir()
        (self.root / 'data').mkdir()
        for name in ('app.js', 'style.css', 'index.template.html', 'vendor/lucide-subset.js'):
            target = self.root / name
            target.parent.mkdir(exist_ok=True)
            target.write_bytes((p.ROOT / name).read_bytes())
        self.old = baseline_fixture(4)
        self.previous = mh.advance_history(mh.empty_history(), self.old)
        (self.root / 'markets.json').write_text(json.dumps(configuration(self.old)))
        (self.root / 'data/prices.json').write_text(json.dumps(self.old))
        (self.root / 'data/minimum-history.json').write_text(json.dumps(self.previous))
        self.data = candidate_fixture(self.old, change_price=False)

    def check(self, ledger=None):
        data = revise(self.data)
        if ledger is None:
            ledger = mh.advance_history(self.previous, data)
        # All staged files agree with one another, even in the negative cases.
        p.validate(data)
        mh.assert_matches(ledger, data)
        (self.output / 'prices.json').write_text(json.dumps(data))
        (self.output / 'minimum-history.json').write_text(json.dumps(ledger))
        with patch.object(p, 'ROOT', self.root), patch('sys.argv', ['pipeline.py', '--check', str(self.output)]), \
             patch.object(p, 'fetch', side_effect=AssertionError('offline only')), contextlib.redirect_stdout(io.StringIO()):
            (self.output / 'index.html').write_text(p.render(data, (self.root / 'index.template.html').read_text()))
            p.main()

    def pending(self):
        market = self.data['markets'][0]
        market['status'] = 'pending'
        market['last_verified_at'] = self.old['markets'][0]['last_verified_at']
        market['pending'] = {'fingerprint': 'a' * 64, 'since': self.data['generated_at'], 'reason': 'plan_added'}
        revise(self.data)

    def test_pending_does_not_authorize_resetting_winner_history(self):
        self.pending()
        self.check()
        reset = mh.advance_history(mh.empty_history(), self.data)
        with self.assertRaisesRegex(ValueError, 'minimum history transition'):
            self.check(reset)

    def test_clean_update_cannot_reset_observation_count(self):
        with self.assertRaisesRegex(ValueError, 'minimum history transition'):
            self.check(mh.advance_history(mh.empty_history(), self.data))

    def test_pending_does_not_authorize_pruning_country_history(self):
        self.pending()
        removed = self.data['changes'].pop(0)
        self.data['markets'][0]['history_baseline'] = {'at': removed['at'], 'snapshot': removed['after']}
        with self.assertRaisesRegex(ValueError, 'retained history transition'):
            self.check()

    def test_pending_cannot_renew_verification_or_change_published_price(self):
        self.pending()
        self.data['markets'][0]['last_verified_at'] = self.data['generated_at']
        with self.assertRaisesRegex(ValueError, 'retained market'):
            self.check()
        self.data = candidate_fixture(self.old, change_price=True)
        self.pending()
        with self.assertRaisesRegex(ValueError, 'retained market'):
            self.check()

    def test_removal_requires_a_matching_configuration_change(self):
        self.data['markets'].pop()
        with self.assertRaisesRegex(ValueError, 'configured storefronts'):
            self.check()
        (self.root / 'markets.json').write_text(json.dumps(configuration(self.data)))
        self.check()

    def test_verified_change_and_retained_fx_only_refresh(self):
        self.data = candidate_fixture(self.old)
        self.check()
        self.data = candidate_fixture(self.old, change_price=False)
        for current, prior in zip(self.data['markets'], self.old['markets']):
            current.update(status='retained', last_verified_at=prior['last_verified_at'])
        self.data['fx']['rates']['CNY'] = '8'
        for market in self.data['markets']:
            price = market['offers'][0]['amounts'][0]
            price['cny'] = p.converted(market, price['amount'], self.data['fx'], p.epoch(self.data['generated_at']))
        self.check()

    def test_recovery_uses_git_history_not_staged_ledger(self):
        (self.root / 'data/minimum-history.json').write_text('{}')
        with patch.object(mh, 'backfill_history', return_value=(copy.deepcopy(self.previous), {})) as rebuild:
            self.check()
            rebuild.assert_called_once_with(project_dir=self.root)
