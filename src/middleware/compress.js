'use strict';

const zlib = require('node:zlib');

const COMPRESSIBLE_RE = /^(text\/|application\/(json|javascript|xml|xhtml\+xml)|image\/svg\+xml)/i;
const MIN_COMPRESS_BYTES = 1024;
const CACHE_MAX = 128;
const compressedCache = new Map();

function acceptsToken(headerLower, token) {
  const idx = headerLower.indexOf(token);
  if (idx === -1) return false;
  const end = idx + token.length;
  const before = idx === 0 ? ',' : headerLower[idx - 1];
  if (before !== ',' && before !== ' ' && before !== '\t') return false;
  const after = end >= headerLower.length ? ',' : headerLower[end];
  if (after === ';') {
    const qIdx = headerLower.indexOf('q=', end);
    const commaIdx = headerLower.indexOf(',', end);
    if (qIdx !== -1 && (commaIdx === -1 || qIdx < commaIdx)) {
      const qVal = parseFloat(headerLower.slice(qIdx + 2));
      return Number.isFinite(qVal) && qVal > 0;
    }
  }
  return after === ',' || after === ' ' || after === '\t';
}

function negotiateEncoding(acceptEncodingHeader) {
  if (!acceptEncodingHeader) return null;
  const lower = String(acceptEncodingHeader).toLowerCase();
  if (acceptsToken(lower, 'br')) return 'br';
  if (acceptsToken(lower, 'gzip')) return 'gzip';
  return null;
}

/**
 * Zero-dependency Brotli/gzip response compressor for text/JSON/CSS/JS/SVG.
 * Uses fast gzip (Z_BEST_SPEED) for uncached dynamic API responses to keep CPU/latency low,
 * and Brotli quality 9 (or gzip level 6 fallback) cached by ETag for immutable static assets.
 */
function compressResponse() {
  return function compressMiddleware(req, res, next) {
    if (req.method === 'HEAD' || req.path === '/api/health' || req.path === '/api/services/catalog') {
      return next();
    }
    const accept = req.headers['accept-encoding'];
    if (!accept) return next();
    const acceptLower = String(accept).toLowerCase();
    const acceptsBr = acceptsToken(acceptLower, 'br');
    const acceptsGzip = acceptsToken(acceptLower, 'gzip');
    if (!acceptsBr && !acceptsGzip) return next();

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    let chunks = null;
    let totalLen = 0;
    let buffering = true;

    function shouldSkip() {
      if (res.headersSent) return true;
      if (res.statusCode === 304 || res.statusCode === 204) return true;
      if (res.getHeader('Content-Encoding')) return true;
      const ct = String(res.getHeader('Content-Type') || '');
      if (!ct || !COMPRESSIBLE_RE.test(ct)) return true;
      const cl = res.getHeader('Content-Length');
      if (cl !== undefined && Number(cl) < MIN_COMPRESS_BYTES) return true;
      return false;
    }

    function sendEncoded(encoding, compressed, cb) {
      const prevVary = res.getHeader('Vary');
      if (!prevVary) res.setHeader('Vary', 'Accept-Encoding');
      else if (!String(prevVary).toLowerCase().includes('accept-encoding')) {
        res.setHeader('Vary', `${prevVary}, Accept-Encoding`);
      }
      res.removeHeader('Content-Length');
      res.setHeader('Content-Encoding', encoding);
      res.setHeader('Content-Length', String(compressed.length));
      if (cb) cb();
      return origEnd(compressed);
    }

    function compressAndSend(fullBuf, cb) {
      const etag = res.getHeader('ETag');
      // Use cached Brotli q9 only for non-API fixed static assets (never per-user bytes).
      // Check req.originalUrl (Express strips req.path inside mounted sub-routers).
      const rawUrl = String(req.originalUrl || req.path || '');
      const isApi = rawUrl === '/api' || rawUrl.startsWith('/api/') || rawUrl.startsWith('/api?');
      const cc = String(res.getHeader('Cache-Control') || '').toLowerCase();
      const allowCache = !isApi && Boolean(etag) && (!cc.includes('no-store') || Boolean(res.locals?.cacheCompressedStatic));
      const encoding = allowCache ? (acceptsBr ? 'br' : 'gzip') : (acceptsGzip ? 'gzip' : 'br');
      const cacheId = res.locals?.compressCacheKey || rawUrl.split('?')[0];
      const cacheKey = req.method === 'GET' && allowCache && res.statusCode === 200
        ? `${encoding}:${cacheId}:${etag}`
        : null;
      if (cacheKey) {
        const hit = compressedCache.get(cacheKey);
        if (hit) {
          compressedCache.delete(cacheKey);
          compressedCache.set(cacheKey, hit);
          return sendEncoded(encoding, hit, cb);
        }
      }

      const done = (err, compressed) => {
        if (err || compressed.length >= fullBuf.length) {
          return origEnd(fullBuf, cb);
        }
        if (cacheKey) {
          if (compressedCache.size >= CACHE_MAX) {
            compressedCache.delete(compressedCache.keys().next().value);
          }
          compressedCache.set(cacheKey, compressed);
        }
        return sendEncoded(encoding, compressed, cb);
      };

      if (encoding === 'br') {
        zlib.brotliCompress(
          fullBuf,
          { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: allowCache ? 9 : 4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: fullBuf.length } },
          done
        );
      } else {
        zlib.gzip(fullBuf, { level: allowCache ? 6 : zlib.constants.Z_BEST_SPEED }, done);
      }
      return res;
    }

    res.write = function writeProxy(chunk, enc, cb) {
      if (!buffering) return origWrite(chunk, enc, cb);
      if (shouldSkip()) {
        buffering = false;
        if (chunks) {
          for (const c of chunks) origWrite(c);
          chunks = null;
        }
        return origWrite(chunk, enc, cb);
      }
      if (chunk) {
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc);
        if (!chunks) chunks = [b];
        else chunks.push(b);
        totalLen += b.length;
      }
      if (typeof cb === 'function') cb();
      return true;
    };

    res.end = function endProxy(chunk, enc, cb) {
      if (typeof chunk === 'function') {
        cb = chunk;
        chunk = undefined;
      } else if (typeof enc === 'function') {
        cb = enc;
        enc = undefined;
      }

      if (!buffering) return origEnd(chunk, enc, cb);
      buffering = false;

      if (!chunks) {
        if (!chunk || shouldSkip()) return origEnd(chunk, enc, cb);
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc);
        if (buf.length < MIN_COMPRESS_BYTES) return origEnd(buf, cb);
        return compressAndSend(buf, cb);
      }

      if (chunk) {
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, enc);
        chunks.push(b);
        totalLen += b.length;
      }
      if (shouldSkip() || totalLen < MIN_COMPRESS_BYTES) {
        const pending = chunks;
        chunks = null;
        for (const c of pending) origWrite(c);
        return origEnd(undefined, undefined, cb);
      }

      const fullBuf = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalLen);
      chunks = null;
      return compressAndSend(fullBuf, cb);
    };

    return next();
  };
}

module.exports = { compressResponse, negotiateEncoding };
