import copy
import json
import re
import time
import unittest
from urllib.error import URLError
from urllib.request import Request
from unittest.mock import patch
from pathlib import Path
import tempfile

import pipeline as p

NOW = time.time()


def fixture(code='us', currency='USD', pairs=None):
    pairs = pairs or [['ChatGPT Plus', '$19.99'], ['ChatGPT Go', '$8.00'], ['ChatGPT Plus', '$200.00'], ['100 Credits', '$4.00']]
    app = {'name': 'ChatGPT', 'offers': {'price': 0, 'priceCurrency': currency}, 'author': {'url': f'https://apps.apple.com/{code}/developer/openai-opco-llc/id1684349733'}}
    annotation = {'$kind': 'Annotation', 'title': 'In-App Purchases', 'items': [{'$kind': 'AnnotationItem', 'textPairs': pairs}], 'items_V3': [{'$kind': 'textPair', 'leadingText': a, 'trailingText': b} for a,b in pairs]}
    return f'<link rel="canonical" href="{p.url_for(code)}"><script id=software-application type="application/ld+json">{json.dumps(app)}</script><div>' + ''.join(f'<div class="text-pair svelte-fixture"><span>{a}</span> <span>{b}</span></div>' for a,b in pairs) + f'</div><script type="application/json" id="serialized-server-data">{json.dumps({"data": [annotation]})}</script>'


def good_market():
    return p.observe({'code':'us', 'name':'美国'}, None, NOW, lambda *a,**kw: fixture())


def data_fixture():
    m = good_market()
    m['offers'].append({'label':'ChatGPT Pro 20x','amounts':[{'amount':'200','display':'$200.00'}]})
    m['offers'] = sorted(m['offers'], key=lambda offer: offer['label'])
    m['fingerprint'] = p.digest(p.semantic(m))
    rates = {'USD': '1', 'CNY': '7', 'JPY': '150'}
    fx = {'source_url': p.FX_URL, 'updated_at': p.stamp(NOW), 'rates': rates, 'fallback': False}
    for o in m['offers']:
        for a in o['amounts']:
            a['cny'] = p.converted(m, a['amount'], fx, NOW)
    d = {'schema':1, 'channel':'ios-app-store', 'billing_period':'not_disclosed', 'purchase_eligibility':'not_verified', 'generated_at':p.stamp(NOW), 'markets':[m], 'fx':fx, 'changes':[]}
    d['revision'] = p.digest(d)
    return d


def revise(d):
    d['revision'] = p.digest({k:v for k,v in d.items() if k != 'revision'})
    return d


class AmountTests(unittest.TestCase):
    def test_real_locales(self):
        cases = [('S/ 74.90','PEN','74.9'),('$19.99','USD','19.99'),('¥3,000','JPY','3000'),('₺5.299,99','TRY','5299.99'),('22,99\u00a0€','EUR','22.99'),('₹\u00a019,900','INR','19900'),('₹1,00,000','INR','100000'),('£88.90','GBP','88.9'),('CHF 19.00','CHF','19'),('KWD 6.990','KWD','6.99'),('19\u202f900 ₫','VND','19900'),('₩29,000','KRW','29000'),("CHF 1’999.00",'CHF','1999'),('RM 99.90','MYR','99.9'),('R$ 99,90','BRL','99.9')]
        for text, currency, expected in cases:
            with self.subTest(text=text): self.assertEqual(p.parse_amount(text, currency), expected)

    def test_reject_bad_or_ambiguous_prices(self):
        for text, currency in [('$0','USD'),('-$20','USD'),('$19.99/month','USD'),('$19.99 $200','USD'),('Free','USD'),('19,9 €','EUR'),('19.99,','USD'),('USD 20','JPY'),('€20','USD'),('$1.234,56.78','USD'),('$NaN','USD'),('10%','USD')]:
            with self.subTest(text=text), self.assertRaises((ValueError, p.InvalidOperation)): p.parse_amount(text, currency)


class ParsingTests(unittest.TestCase):
    def test_source_schema_type_drift_fails_as_validation_error(self):
        bad_author = fixture().replace(
            '"author": {"url": "https://apps.apple.com/us/developer/openai-opco-llc/id1684349733"}',
            '"author": []',
        )
        bad_offers = fixture().replace(
            '"offers": {"price": 0, "priceCurrency": "USD"}',
            '"offers": []',
        )
        bad_items = fixture().replace('"items": [', '"items": "bad", "ignored_items": [', 1)
        bad_pairs = fixture().replace('"textPairs": [', '"textPairs": "bad", "ignored_pairs": [', 1)
        bad_v3 = fixture().replace('"items_V3": [', '"items_V3": "bad", "ignored_v3": [', 1)
        for source in (bad_author, bad_offers, bad_items, bad_pairs, bad_v3):
            with self.subTest(source=source[:120]), self.assertRaises(ValueError):
                p.parse_store(source, 'us')

    def test_free_app_is_not_subscription_price(self):
        result = p.parse_store(fixture(), 'us')
        self.assertEqual(result['currency'], 'USD')
        self.assertEqual([o['label'] for o in result['offers']], ['ChatGPT Go','ChatGPT Plus'])
        self.assertEqual([a['amount'] for a in result['offers'][1]['amounts']], ['19.99','200'])
        self.assertEqual(result['unclassified_labels'], ['100 Credits'])
        self.assertNotIn('period', json.dumps(result))

    def test_new_plan_label_is_preserved(self):
        for label in ['ChatGPT New Tier', 'ChatGPT Pro ×5', 'ChatGPT Team & Business', 'ChatGPT Pro: Max']:
            with self.subTest(label=label):
                result = p.parse_store(fixture(pairs=[[label, '$44.00']]), 'us')
                self.assertEqual(result['offers'][0]['label'], label)

    def test_no_recognized_chatgpt_plan_fails_closed(self):
        with self.assertRaisesRegex(ValueError, 'no recognized paid plans'):
            p.parse_store(fixture(pairs=[['100 Credits', '$4.00']]), 'us')

    def test_country_identity(self):
        with self.assertRaises(ValueError): p.parse_store(fixture('jp','JPY',[['ChatGPT Plus','¥3,000']]), 'us')

    def test_canonical_slug_can_change_when_storefront_and_app_id_match(self):
        changed = fixture().replace(
            p.url_for('us'),
            'https://apps.apple.com/us/app/chatgpt-ai/id6448311069'
        )
        self.assertEqual(p.parse_store(changed, 'us')['currency'], 'USD')

    def test_app_display_name_can_change_without_breaking_identity(self):
        renamed = fixture().replace('"name": "ChatGPT"', '"name": "ChatGPT by OpenAI"', 1)
        self.assertEqual(p.parse_store(renamed, 'us')['currency'], 'USD')

    def test_purchase_annotation_title_can_change_when_structure_is_unique(self):
        renamed = fixture().replace('"title": "In-App Purchases"', '"title": "Subscriptions"', 1)
        result = p.parse_store(renamed, 'us')
        self.assertEqual([offer['label'] for offer in result['offers']], ['ChatGPT Go', 'ChatGPT Plus'])

    def test_developer_url_path_can_change_but_host_and_id_cannot(self):
        changed = fixture().replace(
            'https://apps.apple.com/us/developer/openai-opco-llc/id1684349733',
            'https://apps.apple.com/us/publisher/openai-opco-llc/id1684349733',
        )
        self.assertEqual(p.parse_store(changed, 'us')['currency'], 'USD')
        evil = changed.replace('https://apps.apple.com/us/publisher/', 'https://evil.example/us/publisher/')
        with self.assertRaises(ValueError):
            p.parse_store(evil, 'us')

    def test_fake_developer(self):
        with self.assertRaises(ValueError): p.parse_store(fixture().replace('1684349733','9999999999'), 'us')

    def test_visible_disagreement(self):
        with self.assertRaises(ValueError): p.parse_store(fixture().replace('<span>$19.99</span>', '<span>$99.99</span>'), 'us')

    def test_missing_visible(self):
        with self.assertRaises(ValueError): p.parse_store(fixture().replace('class="text-pair', 'class="changed-pair'), 'us')

    def test_extra_visible_chatgpt_plan_fails_closed(self):
        source = fixture().replace(
            '</div><script type="application/json" id="serialized-server-data">',
            '<div class="text-pair svelte-fixture"><span>ChatGPT Future Max</span><span>$44.00</span></div>'
            '</div><script type="application/json" id="serialized-server-data">',
        )
        with self.assertRaises(ValueError):
            p.parse_store(source, 'us')

    def test_structured_disagreement(self):
        with self.assertRaises(ValueError): p.parse_store(fixture().replace('"trailingText": "$19.99"', '"trailingText": "$99.99"'), 'us')

    def test_duplicate_script(self):
        with self.assertRaises(ValueError): p.parse_store(fixture() + '<script id=software-application>{}</script>', 'us')

    def test_currency_semantic_identity(self):
        us = p.parse_store(fixture(), 'us')
        self.assertEqual(us['fingerprint'], p.digest(p.semantic(us)))

    def test_script_content_is_not_dom_price(self):
        source = fixture().replace('<span>$19.99</span>', '<span>unavailable</span>')
        with self.assertRaises(ValueError): p.parse_store(source, 'us')


class ObservationTests(unittest.TestCase):
    def test_initial_double_fetch(self):
        calls = []
        def getter(*a, **kw): calls.append(kw.get('confirm')); return fixture()
        result = p.observe({'code':'us','name':'美国'}, None, NOW, getter)
        self.assertEqual(result['status'], 'verified')
        self.assertEqual(calls, [None, True])

    def test_failure_preserves_exact_old_price_time(self):
        old = good_market()
        def fail(*a, **kw): raise URLError('offline')
        new = p.observe({'code':'us','name':'美国'}, old, NOW+86400, fail)
        self.assertEqual(new['status'], 'retained')
        self.assertEqual(new['last_verified_at'], old['last_verified_at'])
        self.assertNotEqual(new['last_checked_at'], old['last_checked_at'])
        self.assertEqual(new['offers'], old['offers'])
        self.assertEqual(old['status'], 'verified')

    def test_failure_without_baseline_never_creates_zero(self):
        new = p.observe({'code':'us','name':'美国'}, None, NOW, lambda *a,**kw: '403 forbidden')
        self.assertEqual(new['status'], 'unavailable')
        self.assertEqual(new['offers'], [])

    def test_normal_single_variant_change_double_confirmed(self):
        old = good_market()
        new = p.observe({'code':'us','name':'美国'}, old, NOW+86400, lambda *a,**kw: fixture().replace('$8.00','$9.00'))
        self.assertEqual(new['status'], 'verified')
        self.assertNotEqual(new['fingerprint'], old['fingerprint'])

    def test_same_count_multi_variant_change_enters_pending(self):
        old = good_market()
        getter = lambda *a,**kw: fixture().replace('$19.99','$21.99').replace('$200.00','$189.99')
        pending = p.observe({'code':'us','name':'美国'}, old, NOW+86400, getter)
        self.assertEqual(pending['status'], 'pending')
        self.assertEqual(pending['pending']['reason'], 'multi_variant_price_change')

    def test_changed_price_disagreement_keeps_old(self):
        old = good_market()
        new = p.observe({'code':'us','name':'美国'}, old, NOW+86400, lambda *a,**kw: fixture().replace('19.99', '23.99' if kw else '21.99'))
        self.assertEqual(new['status'], 'retained')
        self.assertEqual(new['fingerprint'], old['fingerprint'])

    def test_plan_removal_and_variant_count_change_enter_pending(self):
        old = good_market()
        removed_plan = lambda *a, **kw: fixture(pairs=[
            ['ChatGPT Plus', '$19.99'],
            ['ChatGPT Plus', '$200.00'],
            ['100 Credits', '$4.00'],
        ])
        pending_removed = p.observe({'code':'us','name':'美国'}, old, NOW+86400, removed_plan)
        self.assertEqual(pending_removed['status'], 'pending')
        self.assertEqual(pending_removed['fingerprint'], old['fingerprint'])

        one_plus_variant = lambda *a, **kw: fixture(pairs=[
            ['ChatGPT Plus', '$19.99'],
            ['ChatGPT Go', '$8.00'],
            ['100 Credits', '$4.00'],
        ])
        pending_variant = p.observe({'code':'us','name':'美国'}, old, NOW+86400, one_plus_variant)
        self.assertEqual(pending_variant['status'], 'pending')
        self.assertEqual(pending_variant['fingerprint'], old['fingerprint'])

    def test_new_plan_addition_waits_then_accepts(self):
        old = good_market()
        getter = lambda *a, **kw: fixture(pairs=[
            ['ChatGPT Plus', '$19.99'],
            ['ChatGPT Go', '$8.00'],
            ['ChatGPT Plus', '$200.00'],
            ['ChatGPT New Tier', '$44.00'],
            ['100 Credits', '$4.00'],
        ])
        pending = p.observe({'code':'us','name':'美国'}, old, NOW+86400, getter)
        self.assertEqual(pending['status'], 'pending')
        self.assertEqual(pending['pending']['reason'], 'plan_added')
        accepted = p.observe({'code':'us','name':'美国'}, pending, NOW+2*86400, getter)
        self.assertEqual(accepted['status'], 'verified')
        self.assertIn('ChatGPT New Tier', [offer['label'] for offer in accepted['offers']])

    def test_known_pro_rename_is_not_quarantined(self):
        old_getter = lambda *a, **kw: fixture(pairs=[['ChatGPT Pro 5x', '$100.00']])
        old = p.observe({'code':'us','name':'美国'}, None, NOW, old_getter)
        renamed_getter = lambda *a, **kw: fixture(pairs=[['ChatGPT Pro $100', '$100.00']])
        renamed = p.observe({'code':'us','name':'美国'}, old, NOW+86400, renamed_getter)
        self.assertEqual(renamed['status'], 'verified')
        self.assertEqual([offer['label'] for offer in renamed['offers']], ['ChatGPT Pro $100'])
        self.assertFalse(p.unusual(old, renamed))

    def test_rename_plus_material_price_jump_still_enters_pending(self):
        old_getter = lambda *a, **kw: fixture(pairs=[['ChatGPT Pro 5x', '$100.00']])
        old = p.observe({'code':'us','name':'美国'}, None, NOW, old_getter)
        renamed_getter = lambda *a, **kw: fixture(pairs=[['ChatGPT Pro $100', '$300.00']])
        renamed = p.observe({'code':'us','name':'美国'}, old, NOW+86400, renamed_getter)
        self.assertEqual(renamed['status'], 'pending')
        self.assertEqual(renamed['fingerprint'], old['fingerprint'])

    def test_successful_pending_observation_clears_stale_source_error(self):
        old = good_market()
        retained = p.observe(
            {'code':'us','name':'美国'},
            old,
            NOW + 3600,
            lambda *a, **kw: (_ for _ in ()).throw(URLError('offline')),
        )
        self.assertEqual(retained['status'], 'retained')
        self.assertIn('error', retained)

        getter = lambda *a, **kw: fixture().replace('19.99', '99.99')
        pending = p.observe({'code':'us','name':'美国'}, retained, NOW + 86400, getter)
        self.assertEqual(pending['status'], 'pending')
        self.assertNotIn('error', pending)
        self.assertNotIn('error_detail', pending)

    def test_pending_clock_survives_transient_fetch_failure(self):
        old = good_market()
        getter = lambda *a, **kw: fixture().replace('19.99','99.99')
        pending = p.observe({'code':'us','name':'美国'}, old, NOW+86400, getter)
        self.assertEqual(pending['status'], 'pending')
        evidence = copy.deepcopy(pending['pending'])

        failed = p.observe(
            {'code':'us','name':'美国'},
            pending,
            NOW+86400+3600,
            lambda *a, **kw: (_ for _ in ()).throw(URLError('offline')),
        )
        self.assertEqual(failed['status'], 'retained')
        self.assertEqual(failed['pending'], evidence)

    def test_large_jump_recovers_automatically_after_18_hours(self):
        old = good_market()
        getter = lambda *a,**kw: fixture().replace('19.99','99.99')
        waiting = p.observe({'code':'us','name':'美国'}, old, NOW+86400, getter)
        self.assertEqual(waiting['status'], 'pending')
        self.assertEqual(waiting['last_verified_at'], old['last_verified_at'])
        waiting2 = p.observe({'code':'us','name':'美国'}, waiting, NOW+86400+3600, getter)
        self.assertEqual(waiting2['pending'], waiting['pending'])
        accepted = p.observe({'code':'us','name':'美国'}, waiting2, NOW+2*86400, getter)
        self.assertEqual(accepted['status'], 'verified')
        self.assertNotIn('pending', accepted)

    def test_recovery_to_old_clears_pending(self):
        old = good_market(); old['pending'] = {'fingerprint':'bad','since':p.stamp(NOW)}
        result = p.observe({'code':'us','name':'美国'}, old, NOW+100, lambda *a,**kw: fixture())
        self.assertNotIn('pending', result)

    def test_redirect_country_host_or_app_rejected(self):
        handler = p.RestrictedRedirect()
        for target in [
            p.url_for('jp'),
            'http://apps.apple.com/us/app/chatgpt/id6448311069',
            'https://evil.example/us/app/chatgpt/id6448311069',
            'https://apps.apple.com/us/app/other/id1234567890',
        ]:
            with self.subTest(target=target), self.assertRaises(ValueError):
                handler.redirect_request(Request(p.url_for('us')), None, 302, '', {}, target)

    def test_language_and_slug_redirect_allowed(self):
        handler = p.RestrictedRedirect()
        language = handler.redirect_request(Request(p.url_for('de')+'?l=en-US'), None, 302, '', {}, p.url_for('de')+'?l=en-GB')
        self.assertIn('en-GB', language.full_url)
        slug = handler.redirect_request(
            Request(p.url_for('us')),
            None, 302, '', {},
            'https://apps.apple.com/us/app/chatgpt-ai/id6448311069'
        )
        self.assertIn('/us/app/chatgpt-ai/id6448311069', slug.full_url)

    def test_source_allowlist(self):
        with self.assertRaises(ValueError): p.fetch('https://example.com/')


class ContractTests(unittest.TestCase):
    def test_valid_data(self): p.validate(data_fixture(), NOW)

    def test_pending_evidence_contract_and_legacy_reason_compatibility(self):
        data=data_fixture()
        market=data['markets'][0]
        market['status']='pending'
        market['pending']={'fingerprint':'a'*64,'since':market['last_checked_at'],'reason':'extreme_price_change'}
        revise(data)
        p.validate(data,NOW)

        legacy=copy.deepcopy(data)
        legacy['markets'][0]['pending'].pop('reason')
        revise(legacy)
        p.validate(legacy,NOW)

        retained=copy.deepcopy(data)
        retained['markets'][0]['status']='retained'
        retained['markets'][0]['error']='source_unverified'
        retained['markets'][0]['error_detail']='URLError: offline'
        revise(retained)
        p.validate(retained,NOW)

        bad=copy.deepcopy(data)
        bad['markets'][0]['pending']['reason']='guess_the_plan'
        revise(bad)
        with self.assertRaises(ValueError):
            p.validate(bad,NOW)

    def test_corruption(self):
        d=data_fixture(); d['markets'][0]['name']='changed'
        with self.assertRaises(ValueError): p.validate(d,NOW)

    def test_forged_cny(self):
        d=data_fixture(); d['markets'][0]['offers'][0]['amounts'][0]['cny']='1.00'; revise(d)
        with self.assertRaises(ValueError): p.validate(d,NOW)

    def test_duplicate_identity(self):
        d=data_fixture(); d['markets'].append(copy.deepcopy(d['markets'][0])); revise(d)
        with self.assertRaises(ValueError): p.validate(d,NOW)

    def test_no_monthly_inference(self):
        d=data_fixture(); d['billing_period']='month'; revise(d)
        with self.assertRaises(ValueError): p.validate(d,NOW)

    def test_future_timestamp(self):
        d=data_fixture(); d['generated_at']=p.stamp(NOW+10000); revise(d)
        with self.assertRaises(ValueError): p.validate(d,NOW)

    def test_old_verified_prices_remain_converted_without_age_limit(self):
        d=data_fixture(); m=d['markets'][0]
        for days in (2, 8, 365, 3650):
            self.assertEqual(p.converted(m,'20',d['fx'],NOW+days*86400), '140.00')

    def test_missing_currency_not_converted(self):
        d=data_fixture(); m=d['markets'][0]; m['currency']='AAA'
        self.assertIsNone(p.converted(m,'20',d['fx'],NOW))

    def test_decimal_exact(self):
        d=data_fixture(); m=d['markets'][0]
        self.assertEqual(p.converted(m,'19.99',d['fx'],NOW),'139.93')

    def test_fx_schema_type_drift_uses_existing_fallback(self):
        old=data_fixture()['fx']
        malformed_payloads=[
            '[]',
            json.dumps({
                'result':'success',
                'base_code':'USD',
                'time_last_update_unix':NOW,
                'rates':[],
            }),
        ]
        for payload in malformed_payloads:
            with self.subTest(payload=payload):
                result=p.collect_fx(NOW+60,old,lambda *a,**kw: payload, {'USD'})
                self.assertIsNotNone(result)
                self.assertTrue(result['fallback'])
                self.assertEqual(result['rates']['USD'],'1')
                self.assertEqual(result['rates']['CNY'],'7')

    def test_fx_fallback_preserves_source_date(self):
        fx=data_fixture()['fx']
        result=p.collect_fx(NOW+86400,fx,lambda *a,**kw: '{}')
        self.assertEqual(result['updated_at'],fx['updated_at']); self.assertTrue(result['fallback'])
        for days in (8, 365, 3650):
            retained = p.collect_fx(NOW+days*86400,fx,lambda *a,**kw: '{}')
            self.assertEqual(retained['updated_at'], fx['updated_at'])
            self.assertEqual(retained['rates'], result['rates'])

    def test_fx_fallback_keeps_known_currencies_when_new_currency_is_missing(self):
        fx=data_fixture()['fx']
        result=p.collect_fx(NOW+86400,fx,lambda *a,**kw: '{}', {'JPY','AAA'})
        self.assertTrue(result['fallback'])
        self.assertEqual(set(result['rates']), {'USD','CNY','JPY'})
        market=copy.deepcopy(data_fixture()['markets'][0]); market['currency']='AAA'
        self.assertIsNone(p.converted(market,'20',result,NOW+86400))

    def test_fx_wrong_base_and_stale_rejected(self):
        for base, updated in [('EUR',NOW),('USD',NOW+86400),('USD',NOW-3*86400)]:
            result=p.collect_fx(NOW,None,lambda *a,**kw: json.dumps({'result':'success','base_code':base,'time_last_update_unix':updated,'rates':{'USD':1,'CNY':7}}))
            self.assertIsNone(result)

    def test_fx_public_payload_keeps_only_required_currencies(self):
        rates = {'USD': 1, 'CNY': 7, 'JPY': 150}
        for first in 'ABCDEFGHIJ':
            for second in 'ABC':
                rates[f'X{first}{second}'] = 2
        payload = {'result':'success','base_code':'USD','time_last_update_unix':NOW,'rates':rates}
        confirmation = [{'base': 'USD', 'quote': code, 'rate': rates[code], 'date': p.stamp(NOW)[:10]}
                        for code in ['USD', 'CNY', 'JPY']]
        result = p.collect_fx(NOW, None, lambda url, **kw: json.dumps(
            payload if url == p.FX_URL else confirmation), {'JPY'})
        self.assertEqual(set(result['rates']), {'USD', 'CNY', 'JPY'})

    def test_staggered_known_aliases_collapse_to_one_logical_plan(self):
        d=copy.deepcopy(data_fixture())
        second=copy.deepcopy(d['markets'][0])
        second['code']='jp'
        second['name']='日本'
        second['source_url']=p.url_for('jp')
        for offer in second['offers']:
            if offer['label']=='ChatGPT Pro 20x':
                offer['label']='ChatGPT Pro $200'
        second['fingerprint']=p.digest(p.semantic(second))
        d['markets'].append(second)
        plans=p.plan_labels(d)
        pro200=[plan for plan in plans if p.plan_ids.plan_identity(plan)=='ChatGPT Pro 20x']
        self.assertEqual(pro200, ['ChatGPT Pro 20x'])
        self.assertEqual(p.market_offer(second, 'ChatGPT Pro 20x')['label'], 'ChatGPT Pro $200')

    def test_verified_new_label_beats_more_stale_old_labels(self):
        d=copy.deepcopy(data_fixture())
        current=d['markets'][0]
        for offer in current['offers']:
            if offer['label']=='ChatGPT Pro 20x':
                offer['label']='ChatGPT Pro $200'
        current['fingerprint']=p.digest(p.semantic(current))

        for code in ('jp','gb'):
            stale=copy.deepcopy(current)
            stale['code']=code
            stale['name']=code.upper()
            stale['source_url']=p.url_for(code)
            stale['status']='retained'
            for offer in stale['offers']:
                if offer['label']=='ChatGPT Pro $200':
                    offer['label']='ChatGPT Pro 20x'
            stale['fingerprint']=p.digest(p.semantic(stale))
            d['markets'].append(stale)

        pro200=[plan for plan in p.plan_labels(d) if p.plan_ids.plan_identity(plan)=='ChatGPT Pro 20x']
        self.assertEqual(pro200, ['ChatGPT Pro $200'])

    def test_known_rename_does_not_consume_country_history_capacity(self):
        old=p.observe({'code':'us','name':'美国'}, None, NOW, lambda *a,**kw: fixture(pairs=[['ChatGPT Pro 5x','$100.00']]))
        renamed=p.observe({'code':'us','name':'美国'}, old, NOW+86400, lambda *a,**kw: fixture(pairs=[['ChatGPT Pro $100','$100.00']]))
        self.assertFalse(p.should_record_history_change(old, renamed))

        changed=p.observe({'code':'us','name':'美国'}, old, NOW+86400, lambda *a,**kw: fixture(pairs=[['ChatGPT Pro $100','$105.00']]))
        self.assertTrue(p.should_record_history_change(old, changed))

    def test_documented_numeric_pro_labels_keep_price_series_identity(self):
        self.assertEqual(p.plan_ids.plan_identity('ChatGPT Pro'), 'ChatGPT Pro')
        self.assertEqual(p.plan_ids.plan_identity('ChatGPT Pro 100'), 'ChatGPT Pro 5x')
        self.assertEqual(p.plan_ids.plan_identity('ChatGPT Pro 200'), 'ChatGPT Pro 20x')
        self.assertEqual(p.plan_ids.plan_identity('ChatGPT Pro 500'), 'ChatGPT Pro 500')

    def test_main_table_uses_plan_local_minimum_without_cross_plan_inference(self):
        plus = {'label':'ChatGPT Plus','amounts':[{'amount':'19.99'},{'amount':'200'}]}
        close_prices = {'label':'ChatGPT Plus','amounts':[{'amount':'19.99'},{'amount':'29.99'}]}
        three_prices = {'label':'ChatGPT Plus','amounts':[{'amount':'9.99'},{'amount':'19.99'},{'amount':'200'}]}
        one_price = {'label':'ChatGPT Plus','amounts':[{'amount':'19.99'}]}
        other_plan = {'label':'ChatGPT Pro 5x','amounts':[{'amount':'100'},{'amount':'200'}]}
        unsorted = {'label':'ChatGPT Future','amounts':[{'amount':'40'},{'amount':'8'},{'amount':'20'}]}

        self.assertEqual([a['amount'] for a in p.display_amounts(plus)], ['19.99'])
        self.assertEqual([a['amount'] for a in p.display_amounts(close_prices)], ['19.99'])
        self.assertEqual([a['amount'] for a in p.display_amounts(three_prices)], ['9.99'])
        self.assertEqual([a['amount'] for a in p.display_amounts(one_price)], ['19.99'])
        self.assertEqual([a['amount'] for a in p.display_amounts(other_plan)], ['100'])
        self.assertEqual([a['amount'] for a in p.display_amounts(unsorted)], ['8'])

    def test_verified_coverage_ratio_rounds_up_to_contract(self):
        self.assertEqual(p.minimum_verified_required(59), 48)
        self.assertEqual(p.minimum_verified_required(10), 10)
        self.assertEqual(p.minimum_verified_required(11), 10)
        self.assertEqual(p.minimum_verified_required(13), 11)

    def test_previous_baseline_and_history_are_scoped_to_current_markets(self):
        old = {
            'markets': [{'code':'us','value':1}, {'code':'bd','value':2}],
            'changes': [{'code':'us','at':'a'}, {'code':'bd','at':'b'}],
        }
        previous, changes = p.scope_previous(old, {'us'})
        self.assertEqual(set(previous), {'us'})
        self.assertEqual([change['code'] for change in changes], ['us'])

    def test_static_projection_and_escape(self):
        d=data_fixture()
        d['markets'][0]['name']='</script><script>alert(1)</script>'; revise(d)
        template=(p.ROOT/'index.template.html').read_text(encoding='utf-8')
        page=p.render(d,template)
        self.assertNotIn('</script><script>alert(1)',page)
        self.assertIn('&lt;/script&gt;',page)
        self.assertEqual(page.count('<tr data-market-id="us">'),1)
        self.assertIn('class="country-history-button" disabled',page)
        self.assertIn('data-plan-header="true" data-plan="ChatGPT Go"',page)
        self.assertIn('data-plan-header="true" data-plan="ChatGPT Plus"',page)
        self.assertIn('class="minimum-card"',page)
        self.assertRegex(page, r'app\.js\?v=[a-f0-9]{12}')
        self.assertRegex(page, r'style\.css\?v=[a-f0-9]{12}')
        self.assertRegex(page, r'lucide-subset\.js\?v=[a-f0-9]{12}')
        page_revision = re.search(r'<meta name="chatgpt-page-revision" content="([a-f0-9]{64})">', page)
        self.assertIsNotNone(page_revision)
        changed_template = template.replace('</head>', '<!-- projection-change --></head>')
        changed_page = p.render(d, changed_template)
        changed_revision = re.search(r'<meta name="chatgpt-page-revision" content="([a-f0-9]{64})">', changed_page)
        self.assertIsNotNone(changed_revision)
        self.assertNotEqual(page_revision.group(1), changed_revision.group(1))
        self.assertIn('data-lucide="arrow-up"',page)
        self.assertIn('mobile-rank-sr visually-hidden',page)
        self.assertIn('全球价格排名第 1',page)
        self.assertNotIn('已覆盖地区价格排名第',page)
        self.assertIn('各套餐全球最低价',page)
        self.assertIn('全球 ChatGPT App Store 标价',page)
        self.assertRegex(page, r'<dd id="marketCount">\d+ 个地区</dd>')
        plus_cell = re.search(r'<td class="price-cell[^"]*" data-plan="ChatGPT Plus">([\s\S]*?)</td>', page)
        self.assertIsNotNone(plus_cell)
        self.assertIn('<span class="price-local">$19.99</span>', plus_cell.group(1))
        self.assertNotIn('<span class="price-local">$200.00</span>', plus_cell.group(1))
        self.assertIn('"display":"$200.00"',page)
        self.assertIn('139.93', plus_cell.group(1))
        self.assertNotIn('<span class="price-amount">1,400.00</span>', plus_cell.group(1))
        self.assertNotIn('id="refresh"',page)
        self.assertNotIn('\\n<tr data-market-id=',page)
        self.assertEqual(page,p.render(d,template))

    def test_static_unavailable_market_uses_localized_noninteractive_labels(self):
        d=copy.deepcopy(data_fixture())
        available=d['markets'][0]
        unavailable=copy.deepcopy(available)
        unavailable['code']='jp'
        unavailable['name']='日本'
        unavailable['source_url']=p.url_for('jp')
        unavailable['offers']=[]
        unavailable['status']='unavailable'
        for key in ('currency','unclassified_labels','source_sha256','fingerprint','last_verified_at'):
            unavailable.pop(key,None)
        d['markets']=[available,unavailable]
        revise(d)
        page=p.render(d,(p.ROOT/'index.template.html').read_text(encoding='utf-8'))
        self.assertIn('id="marketCount">1 个地区', page)
        self.assertIn('id="resultSummary" aria-live="polite">2 个地区', page)
        self.assertEqual(len(re.findall(r'<tr data-market-id=', page)), 2)
        self.assertIn('JP · —',page)
        self.assertIn('<span class="mobile-rank-sr visually-hidden">排名暂不可用</span>',page)
        self.assertIn('，暂无价格历史',page)
        unavailable_row = re.search(r'<tr data-market-id="jp">(.*?)</tr>', page, re.S)
        self.assertIsNotNone(unavailable_row)
        self.assertNotIn('全球价格排名第', unavailable_row.group(1))
        self.assertNotIn('JP · — · unavailable',page)

    def test_static_ranks_include_last_accepted_prices_after_failure(self):
        d=copy.deepcopy(data_fixture())
        stale=copy.deepcopy(d['markets'][0])
        stale['code']='jp'
        stale['name']='日本'
        stale['source_url']=p.url_for('jp')
        stale['status']='retained'
        stale['last_verified_at']=p.stamp(NOW-p.FRESH-1)
        d['markets'].append(stale)
        revise(d)
        page=p.render(d,(p.ROOT/'index.template.html').read_text(encoding='utf-8'))
        row=re.search(r'<tr data-market-id="jp">([\s\S]*?)</tr>',page)
        self.assertIsNotNone(row)
        self.assertIn('全球价格排名第 1',row.group(1))
        self.assertNotIn('排名暂不可用',row.group(1))
        self.assertIn('minimum-badge',row.group(1))

    def test_price_table_date_is_distinct_from_market_verification(self):
        d = copy.deepcopy(data_fixture())
        market = d['markets'][0]
        market['last_verified_at'] = p.stamp(NOW-86400)
        market['status'] = 'retained'
        market['error'] = 'source_unverified'
        market['error_detail'] = 'upstream HTTP 429'
        verified = copy.deepcopy(market)
        verified.update(code='jp', status='verified', last_verified_at=p.stamp(NOW))
        d['markets'].append(verified)
        revise(d)
        self.assertEqual(p.price_date_label(d), '更新于 ' + p.beijing_display(d['generated_at']))
        self.assertEqual(p.comparison_status(d), '')
        page = p.render(d, (p.ROOT/'index.template.html').read_text(encoding='utf-8'))
        self.assertNotIn('沿用旧价', page)
        self.assertIn(market['last_verified_at'], page)
        self.assertEqual(market['status'], 'retained')
        self.assertEqual(p.price_date_label(dict(d, markets=[])), '暂无价格记录')


    def test_static_price_ties_use_stable_market_code_order(self):
        d=copy.deepcopy(data_fixture())
        base=d['markets'][0]
        first=copy.deepcopy(base); first['code']='zz'; first['name']='阿市场'; first['source_url']=p.url_for('zz')
        second=copy.deepcopy(base); second['code']='aa'; second['name']='总市场'; second['source_url']=p.url_for('aa')
        d['markets']=[first,second]
        revise(d)
        page=p.render(d,(p.ROOT/'index.template.html').read_text(encoding='utf-8'))
        self.assertLess(page.index('data-market-id="aa"'),page.index('data-market-id="zz"'))

    def test_static_layout_expands_when_new_plans_appear(self):
        d=copy.deepcopy(data_fixture())
        market=d['markets'][0]
        for index,label in enumerate(['ChatGPT Alpha','ChatGPT Beta','ChatGPT Gamma'], start=1):
            market['offers'].append({'label':label,'amounts':[{'amount':str(40+index),'display':f'${40+index}.00','cny':f'{(40+index)*7:.2f}'}]})
        market['offers']=sorted(market['offers'], key=lambda offer: offer['label'])
        market['fingerprint']=p.digest(p.semantic(market))
        revise(d)
        page=p.render(d,(p.ROOT/'index.template.html').read_text(encoding='utf-8'))
        self.assertIn('style="--plan-count: 6"',page)
        self.assertIn('style="--table-min-width: 1408px"',page)
        for label in ('ChatGPT Alpha','ChatGPT Beta','ChatGPT Gamma'):
            self.assertIn(f'data-plan="{label}"',page)

    def test_history_contract_accepts_valid_and_rejects_malformed_entries(self):
        d=data_fixture()
        before=p.semantic(d['markets'][0])
        after=copy.deepcopy(before)
        after['offers'][0]['amounts'][0]='9'
        d['changes']=[{'at':p.stamp(NOW-60),'code':'us','before':before,'after':after}]
        revise(d)
        p.validate(d,NOW)

        bad_cases=[]
        future=copy.deepcopy(d); future['changes'][0]['at']=p.stamp(NOW+1); revise(future); bad_cases.append(future)
        bad_code=copy.deepcopy(d); bad_code['changes'][0]['code']='USA'; revise(bad_code); bad_cases.append(bad_code)
        orphan=copy.deepcopy(d); orphan['changes'][0]['code']='jp'; revise(orphan); bad_cases.append(orphan)
        same=copy.deepcopy(d); same['changes'][0]['after']=copy.deepcopy(same['changes'][0]['before']); revise(same); bad_cases.append(same)
        duplicate=copy.deepcopy(d); duplicate['changes'][0]['after']['offers'][0]['amounts']=['9','9']; revise(duplicate); bad_cases.append(duplicate)
        extra=copy.deepcopy(d); extra['changes'][0]['before']['extra']=True; revise(extra); bad_cases.append(extra)
        for candidate in bad_cases:
            with self.subTest(candidate=candidate['changes'][0]):
                with self.assertRaises(ValueError):
                    p.validate(candidate,NOW)

    def test_static_summary_uses_actual_default_plan_when_plus_is_absent(self):
        d=data_fixture()
        market=d['markets'][0]
        market['offers']=[offer for offer in market['offers'] if offer['label'] != 'ChatGPT Plus']
        market['fingerprint']=p.digest(p.semantic(market))
        revise(d)
        page=p.render(d,(p.ROOT/'index.template.html').read_text(encoding='utf-8'))
        self.assertIn('个地区 · Go 从低到高', page)
        self.assertNotIn('个地区 · Plus 从低到高', page)

    def test_many_tied_minimum_countries_are_compacted(self):
        d=data_fixture()
        base=d['markets'][0]
        d['markets']=[]
        for code,name in [('us','美国'),('gb','英国'),('ca','加拿大'),('au','澳大利亚')]:
            market=copy.deepcopy(base)
            market['code']=code
            market['name']=name
            market['source_url']=p.url_for(code)
            d['markets'].append(market)
        revise(d)
        page=p.render(d,(p.ROOT/'index.template.html').read_text(encoding='utf-8'))
        self.assertIn('4 个地区并列最低',page)
        self.assertNotIn('美国、英国、加拿大等 4 个地区',page)

    def test_committed_index_is_current_deterministic_projection(self):
        data=json.loads((p.ROOT/'data/prices.json').read_text(encoding='utf-8'))
        template=(p.ROOT/'index.template.html').read_text(encoding='utf-8')
        committed=(p.ROOT/'index.html').read_text(encoding='utf-8')
        self.assertEqual(committed, p.render(data, template))

    def test_committed_minimum_history_matches_current_prices(self):
        import minimum_history
        data=json.loads((p.ROOT/'data/prices.json').read_text(encoding='utf-8'))
        history=json.loads((p.ROOT/'data/minimum-history.json').read_text(encoding='utf-8'))
        self.assertTrue(minimum_history.assert_matches(history,data))

    def test_browser_acceptance_does_not_pin_live_market_prices(self):
        browser = (p.ROOT/'scripts/browser-test.mjs').read_text(encoding='utf-8')
        self.assertIn('sampleMarket', browser)
        self.assertIn('defaultPlan', browser)
        self.assertNotIn("$19.99", browser)
        self.assertNotIn("$200.00", browser)
        self.assertNotIn('data-market-id="us"', browser)

    def test_bad_template_fails(self):
        with self.assertRaises(ValueError): p.render(data_fixture(),'no markers')

    def test_successful_run_writes_self_consistent_three_file_candidate(self):
        import minimum_history
        original_root=p.ROOT
        config=[{'code':code,'name':code.upper()} for code in ['us','gb','ca','au','nz','in','sg','ph','ae','za']]
        base=good_market()
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            (root/'data').mkdir(parents=True)
            (root/'vendor').mkdir(parents=True)
            (root/'markets.json').write_text(json.dumps(config),encoding='utf-8')
            for relative in ('index.template.html','app.js','style.css','vendor/lucide-subset.js'):
                target=root/relative
                target.parent.mkdir(parents=True,exist_ok=True)
                target.write_bytes((original_root/relative).read_bytes())
            baseline=minimum_history.empty_history()
            (root/'data/minimum-history.json').write_text(json.dumps(baseline),encoding='utf-8')

            def observed(item, old, now, getter, *, reviews=None):
                self.assertIsNone(reviews)
                market=copy.deepcopy(base)
                market.update(
                    code=item['code'], name=item['name'], source_url=p.url_for(item['code']),
                    last_checked_at=p.stamp(now), last_verified_at=p.stamp(now), status='verified'
                )
                market['fingerprint']=p.digest(p.semantic(market))
                return market

            fx={'source_url':p.FX_URL,'updated_at':p.stamp(NOW),'rates':{'USD':'1','CNY':'7'},'fallback':False}
            output=root/'candidate'
            with patch.object(p,'ROOT',root), patch.object(p,'observe',side_effect=observed), patch.object(p,'collect_fx',return_value=fx):
                data=p.run(output,NOW)

            self.assertEqual({item.name for item in output.iterdir()},{'prices.json','minimum-history.json','index.html'})
            staged=json.loads((output/'prices.json').read_text(encoding='utf-8'))
            history=json.loads((output/'minimum-history.json').read_text(encoding='utf-8'))
            self.assertEqual(staged,data)
            self.assertTrue(minimum_history.assert_matches(history,staged))
            self.assertEqual(
                (output/'index.html').read_text(encoding='utf-8'),
                p.render(staged,(root/'index.template.html').read_text(encoding='utf-8'))
            )

    def test_global_pending_change_is_published_so_confirmation_clock_can_progress(self):
        import minimum_history
        original_root=p.ROOT
        config=[{'code':code,'name':code.upper()} for code in ['us','gb','ca','au','nz','in','sg','ph','ae','za']]
        base=good_market()
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            (root/'data').mkdir(parents=True)
            (root/'vendor').mkdir(parents=True)
            (root/'markets.json').write_text(json.dumps(config),encoding='utf-8')
            for relative in ('index.template.html','app.js','style.css','vendor/lucide-subset.js'):
                target=root/relative
                target.parent.mkdir(parents=True,exist_ok=True)
                target.write_bytes((original_root/relative).read_bytes())

            old_markets=[]
            fx={'source_url':p.FX_URL,'updated_at':p.stamp(NOW),'rates':{'USD':'1','CNY':'7'},'fallback':False}
            for item in config:
                market=copy.deepcopy(base)
                market.update(
                    code=item['code'], name=item['name'], source_url=p.url_for(item['code']),
                    last_checked_at=p.stamp(NOW), last_verified_at=p.stamp(NOW), status='verified'
                )
                for offer in market['offers']:
                    for amount in offer['amounts']:
                        amount['cny']=p.converted(market,amount['amount'],fx,NOW)
                market['fingerprint']=p.digest(p.semantic(market))
                old_markets.append(market)
            old_data={
                'schema':1,'channel':'ios-app-store','billing_period':'not_disclosed',
                'purchase_eligibility':'not_verified','generated_at':p.stamp(NOW),
                'markets':old_markets,'fx':fx,'changes':[]
            }
            revise(old_data)
            (root/'data/prices.json').write_text(json.dumps(old_data),encoding='utf-8')
            baseline=minimum_history.advance_history(minimum_history.empty_history(),old_data)
            (root/'data/minimum-history.json').write_text(json.dumps(baseline),encoding='utf-8')

            run_now=NOW+3600
            fresh_fx={'source_url':p.FX_URL,'updated_at':p.stamp(run_now),'rates':{'USD':'1','CNY':'7'},'fallback':False}
            def observed(item, old, now, getter, *, reviews=None):
                self.assertIsNone(reviews)
                market=copy.deepcopy(old)
                market['last_checked_at']=p.stamp(now)
                market['status']='pending'
                market['pending']={
                    'fingerprint':'b'*64,
                    'since':p.stamp(now-60),
                    'reason':'extreme_price_change',
                }
                return market

            output=root/'candidate'
            with patch.object(p,'ROOT',root), patch.object(p,'observe',side_effect=observed), patch.object(p,'collect_fx',return_value=fresh_fx):
                data=p.run(output,run_now)

            self.assertTrue(output.exists())
            self.assertTrue(all(market['status']=='pending' for market in data['markets']))
            self.assertTrue(all(market['pending']['since']==p.stamp(run_now-60) for market in data['markets']))
            history=json.loads((output/'minimum-history.json').read_text(encoding='utf-8'))
            self.assertTrue(history['pending_gap'])
            self.assertEqual(history['checked_at'],data['generated_at'])

    def test_total_fx_failure_does_not_publish_candidate(self):
        config=[{'code':c,'name':c} for c in ['us','jp','de','gb','fr','it','ca','au','kr','in']]
        base=good_market()
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            (root/'markets.json').write_text(json.dumps(config), encoding='utf-8')
            output=root/'output'
            with patch.object(p,'ROOT',root), patch.object(p,'observe',side_effect=lambda item,old,now,getter,*,reviews=None: dict(
                copy.deepcopy(base), code=item['code'], name=item['name'], source_url=p.url_for(item['code'])
            )), patch.object(p,'collect_fx',return_value=None):
                with self.assertRaisesRegex(ValueError, 'no usable FX snapshot'):
                    p.run(output,NOW)
            self.assertFalse(output.exists())

    def test_all_failure_does_not_write_output(self):
        config=[{'code':c,'name':c} for c in ['us','jp','de','gb','fr','it','ca','au','kr','in']]
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp); (root/'markets.json').write_text(json.dumps(config), encoding='utf-8')
            with patch.object(p,'ROOT',root), patch.object(p,'observe',side_effect=lambda c,old,now,getter,*,reviews=None: dict(c,offers=[],status='unavailable')):
                with self.assertRaises(ValueError): p.run(root/'output',NOW)
            self.assertFalse((root/'output').exists())


if __name__ == '__main__': unittest.main(verbosity=2)
