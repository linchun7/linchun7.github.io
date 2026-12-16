(() => {
    'use strict';

    const REQUEST_TIMEOUT_MS = 4500;
    const IPV6_TIMEOUT_MS = 2800;
    const LOCAL_REFERENCE_TIMEOUT_MS = 2800;
    const DOMESTIC_PRIORITY = ['ipip'];
    const INTERNATIONAL_IPV4_PRIORITY = ['firstparty', 'ipsb', 'ipify4', 'backup'];

    const routeResults = {
        domestic: { status: 'idle', observations: [], detail: '' },
        international: { status: 'idle', observations: [], detail: '' }
    };
    const localReference = { status: 'idle', observation: null };
    let activeRunId = 0;

    const $ = (id) => document.getElementById(id);
    const normalizeText = (value) => value === null || value === undefined ? '' : String(value).trim();
    const joinText = (values) => values.map(normalizeText).filter(Boolean).join(' · ');

    function joinUniqueText(values) {
        const seen = new Set();
        return values.map(normalizeText).filter(Boolean).filter((value) => {
            const key = value.toLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        }).join(' · ');
    }

    function parseIpv4(value) {
        const text = normalizeText(value);
        if (!/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(text)) return null;
        return text.split('.').map(Number);
    }

    function isIpv6Address(value) {
        const text = normalizeText(value);
        if (!text || !text.includes(':') || text.length > 45 || !/^[0-9a-f:.]+$/i.test(text)) return false;
        try {
            new URL(`http://[${text}]/`);
            return true;
        } catch {
            return false;
        }
    }

    function isPublicIpv4(value) {
        const parts = parseIpv4(value);
        if (!parts) return false;
        const [a, b, c] = parts;
        if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
        if (a === 100 && b >= 64 && b <= 127) return false;
        if (a === 169 && b === 254) return false;
        if (a === 172 && b >= 16 && b <= 31) return false;
        if (a === 192 && b === 88 && c === 99 && parts[3] === 2) return false;
        if (a === 192 && b === 168) return false;
        if (a === 192 && b === 0 && c === 0) return false;
        if (a === 192 && b === 0 && c === 2) return false;
        if (a === 198 && (b === 18 || b === 19)) return false;
        if (a === 198 && b === 51 && c === 100) return false;
        if (a === 203 && b === 0 && c === 113) return false;
        return true;
    }

    function isPublicIpv6(value) {
        if (!isIpv6Address(value)) return false;
        const text = new URL(`http://[${normalizeText(value)}]/`).hostname.slice(1, -1);
        if (text === '::' || text === '::1') return false;
        if (text.startsWith('fc') || text.startsWith('fd')) return false;
        if (/^fe[89ab]/.test(text) || text.startsWith('ff')) return false;
        if (text.startsWith('2001:db8:') || text.startsWith('::ffff:')) return false;
        // Match the exact special-purpose prefixes, independent of compression.
        // Do not reject adjacent allocations or global exceptions in 2001::/23.
        const [head, tail = ''] = text.split('::');
        const leading = head ? head.split(':').map((part) => parseInt(part, 16)) : [];
        const trailing = tail ? tail.split(':').map((part) => parseInt(part, 16)) : [];
        const parts = [...leading, ...Array(8 - leading.length - trailing.length).fill(0), ...trailing];
        if (parts[0] === 0x100 && parts[1] === 0 && parts[2] === 0 && parts[3] === 0) return false; // 100::/64 discard-only
        if (parts[0] === 0x2001 && parts[1] === 2 && parts[2] === 0) return false; // 2001:2::/48 benchmarking
        if (parts[0] === 0x3fff && parts[1] < 0x1000) return false; // 3fff::/20 documentation
        if (parts[0] === 0x64 && parts[1] === 0xff9b && parts[2] === 1) return false; // 64:ff9b:1::/48 local translation
        if (parts[0] === 0x100 && parts[1] === 0 && parts[2] === 0 && parts[3] === 1) return false; // 100:0:0:1::/64 dummy
        if (parts[0] === 0x5f00) return false; // 5f00::/16 SRv6 SIDs
        // 2001::/23 is non-global except for its more-specific allocations.
        // Keep Teredo's existing N/A policy; allow only the listed global exceptions.
        if (parts[0] === 0x2001 && parts[1] < 0x200) {
            const protocolAssignmentAllowed = parts[1] === 0 // 2001::/32 Teredo
                || (parts[1] === 1 && parts.slice(2, 7).every((part) => part === 0) && parts[7] >= 1 && parts[7] <= 3) // three /128 anycasts
                || parts[1] === 3 // 2001:3::/32 AMT
                || (parts[1] === 4 && parts[2] === 0x112) // 2001:4:112::/48 AS112
                || (parts[1] >= 0x20 && parts[1] < 0x30) // 2001:20::/28 ORCHIDv2
                || (parts[1] >= 0x30 && parts[1] < 0x40); // 2001:30::/28 DETs
            if (!protocolAssignmentAllowed) return false;
        }
        return true;
    }

    function ipFamily(value) {
        if (parseIpv4(value)) return 4;
        if (isIpv6Address(value)) return 6;
        return null;
    }

    function isPublicIpAddress(value) {
        const family = ipFamily(value);
        return family === 4 ? isPublicIpv4(value) : family === 6 ? isPublicIpv6(value) : false;
    }

    class HttpError extends Error {
        constructor(status) {
            super(`HTTP ${status}`);
            this.name = 'HttpError';
            this.status = status;
        }
    }

    function createTimeoutError() {
        const error = new Error('请求超时');
        error.name = 'TimeoutError';
        return error;
    }

    async function fetchJson(url, timeoutMs = REQUEST_TIMEOUT_MS) {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        let timeoutId;
        const timeoutPromise = new Promise((_, reject) => {
            timeoutId = window.setTimeout(() => {
                if (controller) controller.abort();
                reject(createTimeoutError());
            }, timeoutMs);
        });
        try {
            // Include body consumption in the deadline, including browsers without AbortController.
            const readResponse = async () => {
                const response = await fetch(url, {
                    method: 'GET',
                    mode: 'cors',
                    headers: { Accept: 'application/json' },
                    cache: 'no-store',
                    credentials: 'omit',
                    referrerPolicy: 'no-referrer',
                    ...(controller ? { signal: controller.signal } : {})
                });
                if (!response.ok) throw new HttpError(response.status);
                return response.json();
            };
            return await Promise.race([readResponse(), timeoutPromise]);
        } catch (error) {
            if (error && error.name === 'AbortError') throw createTimeoutError();
            throw error;
        } finally {
            window.clearTimeout(timeoutId);
        }
    }

    function formatError(error) {
        if (!error) return '未响应';
        if (error.name === 'TimeoutError') return '连接超时';
        if (error.name === 'HttpError') return `HTTP ${error.status}`;
        if (error instanceof TypeError) return '网络请求被阻止';
        return normalizeText(error.message) || '未响应';
    }

    function setText(id, value) {
        const element = $(id);
        if (element) element.textContent = normalizeText(value);
    }

    function setStatus(id, state, text) {
        const element = $(id);
        if (!element) return;
        element.className = `status-pill status-${state}`;
        element.textContent = text;
    }

    function setSource(id, state, statusText, detail) {
        setStatus(`source-${id}-status`, state, statusText);
        setText(`source-${id}-detail`, detail);
    }

    function getFirstPartyProbeUrl() {
        const raw = normalizeText(document.querySelector('meta[name="myip-first-party-probe"]')?.getAttribute('content'));
        if (!raw) return '';
        try {
            const url = new URL(raw);
            return url.protocol === 'https:' ? url.href : '';
        } catch {
            return '';
        }
    }

    function makeObservation(ip, source, detail = '', sourceId = '') {
        const value = normalizeText(ip);
        if (!isPublicIpAddress(value)) throw new Error(`${source} 返回了非公网 IP，已忽略`);
        const family = ipFamily(value);
        const normalized = family === 6
            ? new URL(`http://[${value}]/`).hostname.slice(1, -1)
            : parseIpv4(value).join('.');
        return { ip: normalized, family, source, sourceId, detail: normalizeText(detail) };
    }

    function preferredObservation(route, family) {
        return (routeResults[route].observations || []).find((item) => item.family === family) || null;
    }

    function preferredAnyObservation(route) {
        return preferredObservation(route, 4) || preferredObservation(route, 6) || null;
    }

    function routeIsFinal(route) {
        return ['success', 'reference', 'error'].includes(routeResults[route].status);
    }

    function displayIp(route, family) {
        const observation = preferredObservation(route, family);
        if (observation) return observation.ip;
        return routeIsFinal(route) ? '未检测到' : '检测中…';
    }

    function renderRoute(route) {
        const current = routeResults[route];
        if (route === 'domestic') {
            const observation = preferredAnyObservation('domestic');
            setText('domestic-ipv4', observation ? observation.ip : (routeIsFinal('domestic') ? '未检测到' : '检测中…'));
            setText('domestic-ip-label', observation ? `${current.status === 'reference' ? '参考 ' : ''}IPv${observation.family}` : 'IPv4');
        } else {
            setText('international-ipv4', displayIp('international', 4));
            setText('international-ipv6', displayIp('international', 6));
        }
        setText(`${route}-detail`, current.detail || (current.status === 'loading' || current.status === 'idle'
            ? '正在获取网络信息…'
            : '来源未提供地区或运营商信息。'));
        if (current.status === 'loading' || current.status === 'idle') setStatus(`${route}-status`, 'loading', '检测中');
        else if (current.status === 'error') setStatus(`${route}-status`, 'warning', '未获取');
        else if (current.status === 'reference') setStatus(`${route}-status`, 'warning', '参考');
        else setStatus(`${route}-status`, 'success', '已获取');
        renderSummary();
    }

    function observationsForFamily(route, family) {
        return routeResults[route].observations.filter((item) => item.family === family);
    }

    function routeHasDifferentExits(route) {
        return [4, 6].some((family) => new Set(observationsForFamily(route, family).map((item) => item.ip)).size > 1);
    }

    function compareFamily(family) {
        const domestic = observationsForFamily('domestic', family);
        const international = observationsForFamily('international', family);
        if (!domestic.length || !international.length) return null;
        return { same: new Set([...domestic, ...international].map((item) => item.ip)).size === 1 };
    }

    function renderSummary() {
        const domesticFinal = routeIsFinal('domestic');
        const internationalFinal = routeIsFinal('international');
        const domesticOk = routeResults.domestic.status === 'success';
        const domesticReference = routeResults.domestic.status === 'reference';
        const internationalOk = routeResults.international.status === 'success';

        if (!domesticFinal || !internationalFinal) {
            setStatus('summary-status', 'loading', '检测中');
            setText('summary-main', '正在检测…');
            setText('summary-detail', '请稍候');
            return;
        }

        setText('summary-detail', '');
        if (domesticOk && internationalOk) {
            if (routeHasDifferentExits('domestic') || routeHasDifferentExits('international')) {
                setStatus('summary-status', 'warning', '已分流');
                setText('summary-main', '成功的同协议来源检测到不同出口');
                setText('summary-detail', '部分来源返回不同出口，主 IP 按来源优先级显示。');
                return;
            }
            const comparisons = [compareFamily(4), compareFamily(6)].filter(Boolean);
            if (comparisons.some((item) => !item.same)) {
                setStatus('summary-status', 'warning', '已分流');
                setText('summary-main', '国内外访问使用不同出口');
                return;
            }
            if (comparisons.some((item) => item.same)) {
                setStatus('summary-status', 'success', '同一出口');
                setText('summary-main', '国内外访问使用同一出口');
                return;
            }
            setStatus('summary-status', 'success', '已获取');
            setText('summary-main', '国内外 IP 均已获取');
            return;
        }

        setStatus('summary-status', 'warning', '部分结果');
        if (internationalOk && routeHasDifferentExits('international')) {
            setText('summary-detail', '国际同协议来源检测到不同出口，国内路径仍未确认。');
        }
        if (domesticReference && internationalOk) setText('summary-main', '国际 IP 已获取，国内未确认');
        else if (domesticOk && !internationalOk) setText('summary-main', '国内 IP 已获取，国际未确认');
        else if (!domesticOk && internationalOk) setText('summary-main', '国际 IP 已获取，国内未确认');
        else {
            setStatus('summary-status', 'error', '未获取');
            setText('summary-main', '暂未获取可用结果');
        }
    }

    function resetRoutes() {
        routeResults.domestic = { status: 'loading', observations: [], detail: '' };
        routeResults.international = { status: 'loading', observations: [], detail: '' };
        localReference.status = 'loading';
        localReference.observation = null;
        renderRoute('domestic');
        renderRoute('international');
    }

    function resetSources() {
        setSource('ipip', 'loading', '检测中', 'myip.ipip.net');
        setSource('localref', 'loading', '检测中', 'stun.cloudflare.com / stun.l.google.com');
        setSource('firstparty', 'loading', '检测中', 'myip.cfw3.workers.dev');
        setSource('ipsb', 'loading', '检测中', 'api.ip.sb');
        setSource('ipify4', 'loading', '检测中', 'api.ipify.org');
        setSource('backup', 'loading', '检测中', 'ipwho.is');
        setSource('ipify6', 'loading', '检测中', 'api6.ipify.org');
    }

    async function loadIpip() {
        const payload = await fetchJson('https://myip.ipip.net/json');
        if (!payload || payload.ret !== 'ok' || !payload.data) throw new Error('返回格式不正确');
        return makeObservation(payload.data.ip, 'IPIP.NET', joinUniqueText(Array.isArray(payload.data.location) ? payload.data.location : []), 'ipip');
    }

    function getCandidateAddress(candidate) {
        if (!candidate) return '';
        if (candidate.address) return normalizeText(candidate.address);
        const parts = normalizeText(candidate.candidate).split(/\s+/);
        return parts.length >= 6 ? normalizeText(parts[4]) : '';
    }

    async function loadBrowserNetworkReference() {
        const PeerConnection = window.RTCPeerConnection || window.webkitRTCPeerConnection;
        if (typeof PeerConnection !== 'function') return null;
        let pc;
        const found = [];
        try {
            pc = new PeerConnection({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }] });
            pc.createDataChannel('ip-reference');
            await new Promise(async (resolve) => {
                let settled = false;
                const finish = () => {
                    if (settled) return;
                    settled = true;
                    window.clearTimeout(timer);
                    resolve();
                };
                const timer = window.setTimeout(finish, LOCAL_REFERENCE_TIMEOUT_MS);
                pc.onicecandidate = (event) => {
                    if (!event.candidate) return finish();
                    if (!['srflx', 'relay'].includes(normalizeText(event.candidate.type))) return;
                    const address = getCandidateAddress(event.candidate);
                    if (isPublicIpAddress(address) && !found.includes(address)) found.push(address);
                };
                pc.onicecandidateerror = () => {};
                try {
                    const offer = await pc.createOffer();
                    await pc.setLocalDescription(offer);
                } catch {
                    finish();
                }
            });
        } finally {
            if (pc) pc.close();
        }
        const preferred = found.find((ip) => ipFamily(ip) === 4) || found[0];
        return preferred ? makeObservation(preferred, '网络参考', '', 'localref') : null;
    }

    async function loadLocalReference(runId) {
        try {
            const observation = await loadBrowserNetworkReference();
            if (runId !== activeRunId) return;
            localReference.status = observation ? 'success' : 'error';
            localReference.observation = observation;
            if (observation) setSource('localref', 'success', '已获取', `stun.cloudflare.com / stun.l.google.com · IPv${observation.family} ${observation.ip} · 仅供参考`);
            else setSource('localref', 'idle', '未获取', 'stun.cloudflare.com / stun.l.google.com · 未返回公网地址');
        } catch (error) {
            if (runId !== activeRunId) return;
            localReference.status = 'error';
            localReference.observation = null;
            setSource('localref', 'idle', '未获取', `stun.cloudflare.com / stun.l.google.com · ${formatError(error)}`);
        }
    }

    function agreementSummary(observations, family) {
        const relevant = observations.filter((item) => item.family === family);
        if (!relevant.length) return '';
        const unique = new Set(relevant.map((item) => item.ip));
        const sourceCount = new Set(relevant.map((item) => item.sourceId)).size;
        if (unique.size > 1) return `IPv${family}：发现 ${unique.size} 个不同出口`;
        if (sourceCount === 1) return `IPv${family}：仅 1 个来源成功`;
        return `IPv${family}：${sourceCount} 个来源一致`;
    }

    function sourceOutcomeStatus(observation, adopted) {
        if (!observation || !adopted) return null;
        if (observation.sourceId === adopted.sourceId) return { state: 'success', text: '采用' };
        if (observation.family !== adopted.family) return { state: 'success', text: `IPv${observation.family}` };
        if (observation.ip === adopted.ip) return { state: 'success', text: '一致' };
        return { state: 'warning', text: '其他出口' };
    }

    async function runDomesticSource(runId, config) {
        try {
            const observation = await config.loader();
            return runId === activeRunId ? { ...config, observation } : { ...config, observation: null };
        } catch (error) {
            return { ...config, observation: null, error };
        }
    }

    function renderDomesticSourceOutcomes(outcomes, adopted) {
        for (const { id, endpoint, observation, error } of outcomes) {
            if (observation) {
                const status = sourceOutcomeStatus(observation, adopted);
                setSource(id, status.state, status.text, joinText([endpoint, `IPv${observation.family} ${observation.ip}`, observation.detail]));
            } else {
                const invalid = /非公网 IP/.test(formatError(error));
                setSource(id, 'warning', invalid ? '已忽略' : '未响应', joinText([endpoint, formatError(error)]));
            }
        }
    }

    async function loadDomestic(runId) {
        const configs = [
            { id: 'ipip', endpoint: 'myip.ipip.net', loader: loadIpip }
        ];
        const outcomes = await Promise.all(configs.map((config) => runDomesticSource(runId, config)));
        if (runId !== activeRunId) return;
        const observations = outcomes.filter((item) => item.observation).map((item) => item.observation);
        const adopted = DOMESTIC_PRIORITY.map((id) => observations.find((item) => item.sourceId === id && item.family === 4)).find(Boolean)
            || DOMESTIC_PRIORITY.map((id) => observations.find((item) => item.sourceId === id)).find(Boolean)
            || null;
        renderDomesticSourceOutcomes(outcomes, adopted);
        if (adopted) {
            routeResults.domestic = {
                status: 'success',
                observations: [adopted],
                detail: adopted.detail
            };
        } else {
            routeResults.domestic = { status: 'loading', observations: [], detail: '国内网络暂未确认…' };
        }
        renderRoute('domestic');
    }

    function networkDetail(data) {
        const network = data?.network || {};
        return joinUniqueText([network.country, network.region, network.city, network.asn ? `AS${network.asn}` : '', network.organization]);
    }

    async function runInternationalSource(runId, config) {
        try {
            const result = await config.loader();
            const observations = (Array.isArray(result) ? result : [result]).filter(Boolean);
            if (!observations.length) throw new Error('未返回公网 IP');
            return runId === activeRunId ? { ...config, observations } : { ...config, observations: [] };
        } catch (error) {
            return { ...config, observations: [], error };
        }
    }

    function renderInternationalSourceOutcomes(outcomes, adoptedV4, adoptedV6) {
        for (const { id, endpoint, observations, error } of outcomes) {
            if (observations?.length) {
                const current = observations.find((item) => item.family === 4) || observations[0];
                const target = current.family === 4 ? adoptedV4 : adoptedV6;
                const status = sourceOutcomeStatus(current, target);
                const detail = observations.map((item) => joinText([`IPv${item.family} ${item.ip}`, item.detail])).join(' / ');
                setSource(id, status ? status.state : 'success', status ? status.text : '正常', joinText([endpoint, detail]));
            } else {
                const ipv6 = id === 'ipify6';
                setSource(id, ipv6 ? 'idle' : 'warning', ipv6 ? '未检测到' : '未响应', joinText([endpoint, formatError(error)]));
            }
        }
    }

    async function loadInternational(runId) {
        const firstPartyUrl = getFirstPartyProbeUrl();
        const configs = [
            {
                id: 'firstparty', endpoint: 'myip.cfw3.workers.dev', loader: async () => {
                    if (!firstPartyUrl) throw new Error('检测地址未配置');
                    const data = await fetchJson(firstPartyUrl);
                    if (!data || data.schemaVersion !== 1 || data.role !== 'international-first-party') throw new Error('返回格式不正确');
                    const detail = networkDetail(data);
                    const results = [];
                    let validationError = null;
                    const addCandidate = (ip, source, expectedFamily = null) => {
                        const value = normalizeText(ip);
                        if (!value) return;
                        try {
                            const observation = makeObservation(value, source, detail, 'firstparty');
                            if (expectedFamily && observation.family !== expectedFamily) throw new Error(`${source} 返回的地址类型不正确`);
                            if (!results.some((item) => item.ip === observation.ip)) results.push(observation);
                        } catch (error) {
                            validationError = validationError || error;
                        }
                    };
                    addCandidate(data.ip, '国际检测');
                    addCandidate(data.originalIpv6, '国际检测 IPv6', 6);
                    if (!results.length) throw validationError || new Error('未返回公网 IP');
                    return results;
                }
            },
            {
                id: 'ipsb', endpoint: 'api.ip.sb', loader: async () => {
                    const data = await fetchJson('https://api.ip.sb/geoip');
                    return makeObservation(data?.ip, 'IP.SB', joinUniqueText([data?.country, data?.region, data?.city, data?.isp || data?.organization || data?.asn_organization]), 'ipsb');
                }
            },
            {
                id: 'ipify4', endpoint: 'api.ipify.org', loader: async () => {
                    const data = await fetchJson('https://api.ipify.org?format=json');
                    if (!data || ipFamily(data.ip) !== 4) throw new Error('未返回 IPv4');
                    return makeObservation(data.ip, 'IPify', '', 'ipify4');
                }
            },
            {
                id: 'backup', endpoint: 'ipwho.is', loader: async () => {
                    const data = await fetchJson('https://ipwho.is/');
                    if (!data || data.success === false) throw new Error('未返回结果');
                    return makeObservation(data.ip, 'IPWho.is', joinUniqueText([data.country, data.region, data.city, data.connection?.isp || data.connection?.org]), 'backup');
                }
            },
            {
                id: 'ipify6', endpoint: 'api6.ipify.org', loader: async () => {
                    const data = await fetchJson('https://api6.ipify.org?format=json', IPV6_TIMEOUT_MS);
                    if (!data || ipFamily(data.ip) !== 6) throw new Error('未返回 IPv6');
                    return makeObservation(data.ip, 'IPify IPv6', '', 'ipify6');
                }
            }
        ];

        const outcomes = await Promise.all(configs.map((config) => runInternationalSource(runId, config)));
        if (runId !== activeRunId) return;
        const observations = outcomes.flatMap((item) => item.observations || []);
        const adoptedV4 = INTERNATIONAL_IPV4_PRIORITY.map((id) => observations.find((item) => item.sourceId === id && item.family === 4)).find(Boolean) || null;
        const adoptedV6 = observations.find((item) => item.sourceId === 'firstparty' && item.family === 6)
            || observations.find((item) => item.sourceId === 'ipify6' && item.family === 6)
            || observations.find((item) => item.family === 6)
            || null;
        const adopted = adoptedV4 || adoptedV6;
        renderInternationalSourceOutcomes(outcomes, adoptedV4, adoptedV6);

        if (adopted) {
            routeResults.international = {
                status: 'success',
                observations: [
                    ...(adoptedV4 ? [adoptedV4] : []),
                    ...(adoptedV6 && adoptedV6 !== adoptedV4 ? [adoptedV6] : []),
                    ...observations.filter((item) => item !== adoptedV4 && item !== adoptedV6)
                ],
                detail: joinText([adopted.detail, agreementSummary(observations, 4), agreementSummary(observations, 6)])
            };
        } else {
            routeResults.international = { status: 'error', observations: [], detail: '国际网站 IP 暂未获取。' };
        }
        renderRoute('international');
    }

    function finalizeDomesticReference() {
        if (routeResults.domestic.status === 'success') return;
        if (localReference.observation) {
            routeResults.domestic = {
                status: 'reference',
                observations: [localReference.observation],
                detail: '本机网络参考，不代表已确认的国内网站出口。'
            };
            renderRoute('domestic');
            return;
        }
        if (routeResults.international.status === 'success') {
            const source = preferredAnyObservation('international');
            if (source) {
                routeResults.domestic = {
                    status: 'reference',
                    observations: [{ ...source, source: '公网参考', sourceId: 'generic-reference' }],
                    detail: '国内路径未确认，暂显示已获取的公网 IP 作为参考。'
                };
                renderRoute('domestic');
                return;
            }
        }
        routeResults.domestic = { status: 'error', observations: [], detail: '国内网站 IP 暂未确认。' };
        renderRoute('domestic');
    }

    async function runAll() {
        activeRunId += 1;
        const runId = activeRunId;
        resetRoutes();
        resetSources();
        await Promise.all([loadDomestic(runId), loadInternational(runId), loadLocalReference(runId)]);
        if (runId === activeRunId) finalizeDomesticReference();
    }

    function init() {
        $('retry-all')?.addEventListener('click', runAll);
        runAll();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
    else init();
})();
