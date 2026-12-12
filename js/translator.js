/**
 * TestPro Runtime Translation Helper (js/translator.js)
 * ---------------------------------------------------------------------------
 * Automatically translates en/hi authored questions, options, and explanations
 * into regional languages (mr, gu, bn, ta, te, kn, pa) at runtime.
 * Includes in-memory + localStorage caching, serialized rate-limit pacing,
 * abort-on-navigation support, CORS/HTTP cooldown circuit breakers, and
 * clean fallback to en/hi on error.
 */

import { CONFIG } from "./config.js";

const memoryCache = new Map();
const inflightRequests = new Map();
const providerCooldowns = new Map();

let lastRequestAt = 0;
let queueChain = Promise.resolve();

function getTranslationCfg() {
  const cfg = CONFIG.translation || {};
  return {
    enabled: cfg.enabled !== false,
    primarySourceLang: cfg.primarySourceLang || "en",
    secondarySourceLang: cfg.secondarySourceLang || "hi",
    autoTranslateLanguages: Array.isArray(cfg.autoTranslateLanguages)
      ? cfg.autoTranslateLanguages
      : ["mr", "gu", "bn", "ta", "te", "kn", "pa"],
    provider: cfg.provider || "google-gtx",
    endpoint: cfg.endpoint || "https://translate.googleapis.com/translate_a/single",
    fallbackProvider: cfg.fallbackProvider || "",
    fallbackEndpoint: cfg.fallbackEndpoint || "",
    apiKey: cfg.apiKey || "",
    apiKeyHeader: cfg.apiKeyHeader || "",
    timeoutMs: Math.max(1500, Number(cfg.timeoutMs) || 6500),
    minIntervalMs: Math.max(80, Number(cfg.minIntervalMs) || 320),
    cooldownOnRateLimitMs: Math.max(5000, Number(cfg.cooldownOnRateLimitMs) || 25000),
    cooldownOnCorsBlockMs: Math.max(5000, Number(cfg.cooldownOnCorsBlockMs) || 45000),
    cacheStoragePrefix: cfg.cacheStoragePrefix || "testpro_tr_v1::",
    cacheMaxEntries: Math.max(50, Number(cfg.cacheMaxEntries) || 400)
  };
}

function normalizeKeyPart(val) {
  return String(val ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "") || "item";
}

export function getTranslationCacheKey(testId, questionId, targetLang) {
  const { cacheStoragePrefix } = getTranslationCfg();
  return `${cacheStoragePrefix}${normalizeKeyPart(testId)}::${normalizeKeyPart(questionId)}::${normalizeKeyPart(targetLang)}`;
}

export function isAutoTranslatableLang(langCode) {
  const cfg = getTranslationCfg();
  if (!cfg.enabled) return false;
  const code = String(langCode || "").trim().toLowerCase();
  return cfg.autoTranslateLanguages.includes(code);
}

export function hasNativeQuestionContent(question, langCode) {
  if (!question || !langCode) return false;
  const code = String(langCode).trim().toLowerCase();
  const flatPrompt = String(question[`question_${code}`] ?? "").trim();
  const nestedPrompt = String(question[code]?.prompt ?? question[code]?.question ?? "").trim();
  const transPrompt = String(question.translations?.[code]?.prompt ?? question.translations?.[code]?.question ?? "").trim();
  const hasPrompt = Boolean(flatPrompt || nestedPrompt || transPrompt);

  const flatOpts = Array.isArray(question[`options_${code}`]) ? question[`options_${code}`] : [];
  const nestedOpts = Array.isArray(question[code]?.options) ? question[code].options : [];
  const transOpts = Array.isArray(question.translations?.[code]?.options) ? question.translations[code].options : [];
  const opts = flatOpts.length ? flatOpts : nestedOpts.length ? nestedOpts : transOpts;
  const hasOpts = opts.some((o) => String(o ?? "").trim().length > 0);
  return hasPrompt && hasOpts;
}

export function extractSourceQuestionContent(question) {
  const cfg = getTranslationCfg();
  const candidates = [cfg.primarySourceLang, cfg.secondarySourceLang, "en", "hi"].filter(
    (v, idx, arr) => v && arr.indexOf(v) === idx
  );

  for (const code of candidates) {
    const prompt = String(
      question?.[`question_${code}`] ??
        question?.[code]?.prompt ??
        question?.[code]?.question ??
        question?.translations?.[code]?.prompt ??
        question?.translations?.[code]?.question ??
        ""
    ).trim();

    const rawOpts = Array.isArray(question?.[`options_${code}`])
      ? question[`options_${code}`]
      : Array.isArray(question?.[code]?.options)
        ? question[code].options
        : Array.isArray(question?.translations?.[code]?.options)
          ? question.translations[code].options
          : [];
    const options = rawOpts.map((o) => String(o ?? ""));
    const explanation = String(
      question?.[`explanation_${code}`] ??
        (question?.explanation && typeof question.explanation === "object" ? question.explanation[code] : undefined) ??
        question?.[code]?.explanation ??
        question?.translations?.[code]?.explanation ??
        ""
    ).trim();

    if (prompt || options.some((o) => o.trim().length > 0)) {
      return {
        sourceLang: code,
        prompt,
        options,
        explanation
      };
    }
  }

  return null;
}

export function getCachedTranslation({ testId = "default", questionId, targetLang, expectedOptionCount = null }) {
  if (!questionId || !targetLang) return null;
  const key = getTranslationCacheKey(testId, questionId, targetLang);

  const validate = (entry) => {
    if (!entry || !entry.prompt || !Array.isArray(entry.options)) return null;
    if (expectedOptionCount !== null && entry.options.length !== expectedOptionCount) return null;
    return entry;
  };

  const mem = validate(memoryCache.get(key));
  if (mem) return mem;

  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = validate(JSON.parse(raw));
    if (!parsed) return null;
    memoryCache.set(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}

function saveCachedTranslation({ testId = "default", questionId, targetLang, data }) {
  if (!questionId || !targetLang || !data?.prompt || !Array.isArray(data?.options)) return;
  const cfg = getTranslationCfg();
  const key = getTranslationCacheKey(testId, questionId, targetLang);
  const record = {
    prompt: String(data.prompt),
    options: data.options.map((o) => String(o ?? "")),
    explanation: String(data.explanation ?? ""),
    sourceLang: String(data.sourceLang || "en"),
    provider: String(data.provider || cfg.provider),
    cachedAt: Date.now()
  };
  memoryCache.set(key, record);

  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(key, JSON.stringify(record));
    pruneLocalTranslationCache(cfg.cacheStoragePrefix, cfg.cacheMaxEntries);
  } catch (err) {
    if (err?.name === "QuotaExceededError") {
      try {
        pruneLocalTranslationCache(cfg.cacheStoragePrefix, Math.floor(cfg.cacheMaxEntries / 2));
        localStorage.setItem(key, JSON.stringify(record));
      } catch {
        // Keep in-memory cache silently if storage remains full
      }
    }
  }
}

function pruneLocalTranslationCache(prefix, maxEntries) {
  if (typeof localStorage === "undefined") return;
  const entries = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const k = localStorage.key(i);
    if (k && k.startsWith(prefix)) {
      let ts = 0;
      try {
        ts = Number(JSON.parse(localStorage.getItem(k) || "{}").cachedAt || 0);
      } catch {
        ts = 0;
      }
      entries.push({ k, ts });
    }
  }
  if (entries.length <= maxEntries) return;
  entries.sort((a, b) => a.ts - b.ts);
  const toRemove = entries.length - maxEntries;
  for (let i = 0; i < toRemove; i += 1) {
    localStorage.removeItem(entries[i].k);
  }
}

function createAbortError() {
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}

function sleepWithAbort(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function enqueueRateLimited(taskFn, signal) {
  const cfg = getTranslationCfg();
  const next = queueChain.then(async () => {
    if (signal?.aborted) throw createAbortError();
    const waitMs = Math.max(0, lastRequestAt + cfg.minIntervalMs - Date.now());
    if (waitMs > 0) {
      await sleepWithAbort(waitMs, signal);
    }
    if (signal?.aborted) throw createAbortError();
    lastRequestAt = Date.now();
    return taskFn();
  });
  queueChain = next.catch(() => {});
  return next;
}

function fetchWithTimeout(url, options = {}, outerSignal = null, timeoutMs = 6500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Translation timeout")), timeoutMs);

  const forwardAbort = () => controller.abort(createAbortError());
  if (outerSignal) {
    if (outerSignal.aborted) {
      clearTimeout(timer);
      controller.abort(createAbortError());
    } else {
      outerSignal.addEventListener("abort", forwardAbort, { once: true });
    }
  }

  return fetch(url, { ...options, signal: controller.signal }).finally(() => {
    clearTimeout(timer);
    outerSignal?.removeEventListener("abort", forwardAbort);
  });
}

function isProviderOnCooldown(providerName) {
  const until = providerCooldowns.get(providerName) || 0;
  return Date.now() < until;
}

function setProviderCooldown(providerName, ms) {
  providerCooldowns.set(providerName, Date.now() + ms);
}

async function callProviderTranslateText(text, sourceLang, targetLang, { provider, endpoint, apiKey, apiKeyHeader, timeoutMs }, signal) {
  const cleanText = String(text ?? "");
  if (!cleanText.trim()) return "";

  if (provider === "google-gtx") {
    const url = `${endpoint}?client=gtx&sl=${encodeURIComponent(sourceLang)}&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(cleanText)}`;
    const res = await fetchWithTimeout(url, { method: "GET", cache: "no-store" }, signal, timeoutMs);
    if (res.status === 429 || res.status === 503) {
      const err = new Error(`HTTP ${res.status} rate limit`);
      err.code = "RATE_LIMIT";
      throw err;
    }
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.code = "HTTP_ERROR";
      throw err;
    }
    const json = await res.json();
    const chunks = Array.isArray(json?.[0]) ? json[0] : [];
    const translated = chunks.map((c) => (Array.isArray(c) ? c[0] || "" : "")).join("");
    if (!translated.trim()) throw new Error("Empty translation payload");
    return translated.trim();
  }

  if (provider === "mymemory") {
    const url = `${endpoint}?q=${encodeURIComponent(cleanText)}&langpair=${encodeURIComponent(`${sourceLang}|${targetLang}`)}`;
    const res = await fetchWithTimeout(url, { method: "GET", cache: "no-store" }, signal, timeoutMs);
    if (res.status === 429 || res.status === 503) {
      const err = new Error(`HTTP ${res.status} rate limit`);
      err.code = "RATE_LIMIT";
      throw err;
    }
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.code = "HTTP_ERROR";
      throw err;
    }
    const json = await res.json();
    const statusNum = Number(json?.responseStatus || 200);
    if (statusNum === 429) {
      const err = new Error("MyMemory rate limit reached");
      err.code = "RATE_LIMIT";
      throw err;
    }
    const translated = String(json?.responseData?.translatedText || "").trim();
    if (!translated) throw new Error("Empty translation payload");
    return translated;
  }

  // "libretranslate" or "custom" JSON POST endpoint
  const headers = { "Content-Type": "application/json" };
  if (apiKey && apiKeyHeader) {
    headers[apiKeyHeader] = apiKey;
  }
  const body = {
    q: cleanText,
    source: sourceLang,
    target: targetLang,
    format: "text"
  };
  if (apiKey && !apiKeyHeader) {
    body.api_key = apiKey;
  }

  const res = await fetchWithTimeout(
    endpoint,
    {
      method: "POST",
      headers,
      body: JSON.stringify(body)
    },
    signal,
    timeoutMs
  );
  if (res.status === 429 || res.status === 503) {
    const err = new Error(`HTTP ${res.status} rate limit`);
    err.code = "RATE_LIMIT";
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.code = "HTTP_ERROR";
    throw err;
  }
  const json = await res.json();
  const translated = String(
    json?.translatedText ??
      json?.translation ??
      json?.text ??
      json?.translations?.[0]?.translatedText ??
      ""
  ).trim();
  if (!translated) throw new Error("Empty custom translation payload");
  return translated;
}

const BATCH_SEPARATOR = "\n[[TP_SEP_9182]]\n";
const BATCH_SPLIT_RE = /\n*\[\[\s*TP[_\s-]*SEP[_\s-]*9182\s*\]\]\n*/i;

async function translateQuestionViaProvider(src, targetLang, providerCfg, signal) {
  const { prompt, options, explanation, sourceLang } = src;
  const hasExp = Boolean(explanation && explanation.trim().length > 0);
  const items = [prompt, ...options, ...(hasExp ? [explanation] : [])];

  const canBatch =
    providerCfg.provider !== "mymemory" && items.join(BATCH_SEPARATOR).length <= 3600;

  if (canBatch && items.length > 1) {
    const joined = items.join(BATCH_SEPARATOR);
    const batchOut = await enqueueRateLimited(
      () => callProviderTranslateText(joined, sourceLang, targetLang, providerCfg, signal),
      signal
    );
    const parts = batchOut.split(BATCH_SPLIT_RE).map((s) => s.trim());
    if (parts.length === items.length && parts[0] && options.every((_, idx) => Boolean(parts[1 + idx]))) {
      return {
        prompt: parts[0],
        options: options.map((_, idx) => parts[1 + idx]),
        explanation: hasExp ? parts[1 + options.length] || "" : "",
        sourceLang,
        provider: providerCfg.provider
      };
    }
  }

  // Safe per-item ordered translation fallback (also used for MyMemory 500-char limit)
  const translatedPrompt = await enqueueRateLimited(
    () => callProviderTranslateText(prompt, sourceLang, targetLang, providerCfg, signal),
    signal
  );

  const translatedOptions = [];
  for (let i = 0; i < options.length; i += 1) {
    const rawOpt = String(options[i] ?? "").trim();
    if (!rawOpt) {
      translatedOptions.push("");
      continue;
    }
    const trOpt = await enqueueRateLimited(
      () => callProviderTranslateText(rawOpt, sourceLang, targetLang, providerCfg, signal),
      signal
    );
    translatedOptions.push(trOpt);
  }

  let translatedExplanation = "";
  if (hasExp) {
    try {
      translatedExplanation = await enqueueRateLimited(
        () => callProviderTranslateText(explanation, sourceLang, targetLang, providerCfg, signal),
        signal
      );
    } catch (expErr) {
      if (expErr?.name === "AbortError") throw expErr;
      translatedExplanation = explanation;
    }
  }

  return {
    prompt: translatedPrompt,
    options: translatedOptions,
    explanation: translatedExplanation,
    sourceLang,
    provider: providerCfg.provider
  };
}

export async function translateQuestionRuntime({ testId = "default", question, targetLang, signal = null }) {
  const cfg = getTranslationCfg();
  const target = String(targetLang || "").trim().toLowerCase();

  if (!cfg.enabled || !question || !isAutoTranslatableLang(target)) {
    return { ok: false, reason: "not-needed" };
  }

  if (hasNativeQuestionContent(question, target)) {
    return { ok: false, reason: "already-native" };
  }

  const src = extractSourceQuestionContent(question);
  if (!src) {
    return { ok: false, reason: "no-source" };
  }

  const cached = getCachedTranslation({
    testId,
    questionId: question.id,
    targetLang: target,
    expectedOptionCount: src.options.length
  });
  if (cached) {
    return { ok: true, fromCache: true, ...cached };
  }

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return { ok: false, reason: "offline", sourceLang: src.sourceLang };
  }

  const inflightKey = getTranslationCacheKey(testId, question.id, target);
  const existingInflight = inflightRequests.get(inflightKey);
  if (existingInflight && !existingInflight.isAborted()) {
    return existingInflight.promise;
  }

  const runPromise = (async () => {
    const candidates = [
      {
        provider: cfg.provider,
        endpoint: cfg.endpoint,
        apiKey: cfg.apiKey,
        apiKeyHeader: cfg.apiKeyHeader,
        timeoutMs: cfg.timeoutMs
      }
    ];
    if (cfg.fallbackProvider && cfg.fallbackEndpoint && cfg.fallbackProvider !== cfg.provider) {
      candidates.push({
        provider: cfg.fallbackProvider,
        endpoint: cfg.fallbackEndpoint,
        apiKey: "",
        apiKeyHeader: "",
        timeoutMs: cfg.timeoutMs
      });
    }

    let lastReason = "unavailable";

    for (const providerCfg of candidates) {
      if (signal?.aborted) {
        return { ok: false, reason: "aborted", sourceLang: src.sourceLang };
      }
      if (isProviderOnCooldown(providerCfg.provider)) {
        lastReason = "rate-limited";
        continue;
      }

      try {
        const result = await translateQuestionViaProvider(src, target, providerCfg, signal);
        if (result?.prompt && Array.isArray(result.options) && result.options.length === src.options.length) {
          saveCachedTranslation({
            testId,
            questionId: question.id,
            targetLang: target,
            data: result
          });
          return { ok: true, fromCache: false, ...result };
        }
      } catch (err) {
        if (err?.name === "AbortError") {
          return { ok: false, reason: "aborted", sourceLang: src.sourceLang };
        }
        if (err?.code === "RATE_LIMIT") {
          setProviderCooldown(providerCfg.provider, cfg.cooldownOnRateLimitMs);
          lastReason = "rate-limited";
        } else if (err?.name === "TypeError") {
          setProviderCooldown(providerCfg.provider, cfg.cooldownOnCorsBlockMs);
          lastReason = "network-or-cors";
        } else {
          lastReason = "provider-error";
        }
      }
    }

    return { ok: false, reason: lastReason, sourceLang: src.sourceLang };
  })().finally(() => {
    const cur = inflightRequests.get(inflightKey);
    if (cur?.promise === runPromise) {
      inflightRequests.delete(inflightKey);
    }
  });

  inflightRequests.set(inflightKey, {
    promise: runPromise,
    isAborted: () => Boolean(signal?.aborted)
  });
  return runPromise;
}

export function getTranslatorStatus() {
  return {
    memoryEntries: memoryCache.size,
    inflightCount: inflightRequests.size,
    cooldowns: Object.fromEntries(providerCooldowns.entries())
  };
}
