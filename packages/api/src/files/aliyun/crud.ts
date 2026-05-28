import * as fs from 'fs';
import * as crypto from 'node:crypto';
import https from 'node:https';
import { logger } from '@librechat/data-schemas';
import { FileSources, extractEnvVariable } from 'librechat-data-provider';
import type { MistralOCRUploadResult, ServerRequest } from '~/types';

const ALIYUN_OCR_ENDPOINT = 'https://ocr-api.cn-hangzhou.aliyuncs.com';
const ALIYUN_OCR_HOST = 'ocr-api.cn-hangzhou.aliyuncs.com';
const ALIYUN_VERSION = '2021-07-07';
const ALIYUN_OCR_ACTION = 'RecognizeAllText';

/** Helper type for Aliyun OCR request context */
interface AliyunOCRContext {
  req: ServerRequest;
  file: Express.Multer.File;
  loadAuthValues: (params: {
    userId: string;
    authFields: string[];
    optional?: Set<string>;
  }) => Promise<Record<string, string | undefined>>;
}

/**
 * Load Aliyun credentials from ocr config fields.
 */
async function loadAliyunAuthConfig(
  context: AliyunOCRContext,
): Promise<{ accessKeyId: string; accessKeySecret: string }> {
  const ocrConfig = context.req.config?.ocr;

  const rawKeyId = ocrConfig?.apiKey || process.env.ALIYUN_ACCESS_KEY_ID || '';
  const rawKeySecret = ocrConfig?.baseURL || process.env.ALIYUN_ACCESS_KEY_SECRET || '';

  const accessKeyId = extractEnvVariable(rawKeyId) || rawKeyId;
  const accessKeySecret = extractEnvVariable(rawKeySecret) || rawKeySecret;

  if (!accessKeyId || !accessKeySecret) {
    throw new Error(
      'Aliyun OCR credentials not configured. ' +
        'Set OCR_API_KEY / OCR_BASEURL environment variables in .env, ' +
        'or configure ocr.apiKey / ocr.baseURL in librechat.yaml.',
    );
  }

  return { accessKeyId, accessKeySecret };
}

function sha256sumHex(data: string): string {
  return crypto.createHash('sha256').update(data, 'utf8').digest('hex');
}

function hmacSha256(key: Buffer | string, message: string): Buffer {
  return crypto.createHmac('sha256', key).update(message, 'utf8').digest();
}

/**
 * ACS3-HMAC-SHA256 signing for Aliyun V3 RPC-style API.
 *
 * RecognizeAllText uses RPC style:
 *   - Operation parameters (Type, OutputFigure) go in query string (sorted).
 *   - The raw image/PDF binary goes directly as the request body.
 *   - Content-Type: application/octet-stream
 */
function signAliyunRequest(args: {
  method: string;
  canonicalQueryString: string;
  body: Buffer;
  accessKeyId: string;
  accessKeySecret: string;
}): {
  url: string;
  headers: Record<string, string>;
  body: Buffer;
} {
  const { method, canonicalQueryString, body, accessKeyId, accessKeySecret } = args;

  const headers: Record<string, string> = {
    host: ALIYUN_OCR_HOST,
    'Content-Type': 'application/octet-stream',
    accept: 'application/json',
    'x-acs-action': ALIYUN_OCR_ACTION,
    'x-acs-version': ALIYUN_VERSION,
  };

  const now = new Date();
  headers['x-acs-date'] = now.toISOString().replace(/\.\d+Z$/, 'Z');
  headers['x-acs-signature-nonce'] = crypto.randomUUID();

  // SHA256 of the raw binary body
  const payloadHash = crypto.createHash('sha256').update(body).digest('hex');
  headers['x-acs-content-sha256'] = payloadHash;

  const signedHeaders = Object.keys(headers)
    .filter((k) => k.startsWith('x-acs-') || k === 'content-type' || k === 'host')
    .sort();

  const canonicalHeaders = signedHeaders
    .map((k) => `${k.toLowerCase()}:${headers[k].trim()}\n`)
    .join('');

  const canonicalRequest = [
    method.toUpperCase(),
    '/',
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders.join(';'),
    payloadHash,
  ].join('\n');

  const hashedCanonicalRequest = crypto.createHash('sha256').update(canonicalRequest, 'utf8').digest('hex');

  const stringToSign = `ACS3-HMAC-SHA256\n${hashedCanonicalRequest}`;

  const signature = hmacSha256(accessKeySecret, stringToSign).toString('hex');

  headers['Authorization'] = `ACS3-HMAC-SHA256 Credential=${accessKeyId},SignedHeaders=${signedHeaders.join(';')},Signature=${signature}`;

  const qs = canonicalQueryString ? `/?${canonicalQueryString}` : '/';
  const url = `${ALIYUN_OCR_ENDPOINT}${qs}`;

  return { url, headers, body };
}

/**
 * Build query string for Aliyun RecognizeAllText.
 * Parameters must be sorted alphabetically for the V3 signature.
 */
function buildAliyunQueryString(): string {
  const params: Record<string, string> = {
    Type: 'Advanced',
    OutputFigure: 'true',
    OutputTable: 'true',
    OutputRow: 'true',
    OutputParagraph: 'true',
  };
  return Object.keys(params)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
    .join('&');
}

/**
 * Read the raw file buffer for the OCR request body.
 */
function readFileBuffer(file: Express.Multer.File): Buffer {
  return fs.readFileSync(file.path);
}

/**
 * Make an HTTPS request with signed Aliyun V3 headers.
 * Sends the raw binary buffer directly as the request body.
 */
function signedHttpsRequest(args: {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Buffer;
  timeout: number;
}): Promise<{ status: number; data: string }> {
  const { url, method, headers, body, timeout } = args;
  const urlObj = new URL(url);

  return new Promise((resolve, reject) => {
    const opts: https.RequestOptions = {
      hostname: urlObj.hostname,
      port: 443,
      path: urlObj.pathname + urlObj.search,
      method,
      headers: {
        ...headers,
        'Content-Length': Buffer.byteLength(body),
      },
      timeout,
    };

    const req = https.request(opts, (res) => {
      let data = '';
      res.on('data', (chunk: string) => (data += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, data }));
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Aliyun OCR request timed out'));
    });

    req.end(body);
  });
}

/**
 * Extract text from Aliyun OCR RecognizeAllText response.
 *
 * RecognizeAllText 2021-07-07 response shape:
 * {
 *   RequestId: "...",
 *   Data: {
 *     Content: "concatenated text",         // <-- all blocks text joined
 *     Height: number,
 *     Width: number,
 *     SubImageCount: number,
 *     SubImages: [{
 *       SubImageId: number,
 *       Type: string,
 *       Angle: number,
 *       Content: string,                    // <-- text per sub-image
 *       BlockInfo: { BlockCount, BlockDetails: [{ BlockContent, BlockConfidence, ... }] }
 *     }]
 *   }
 * }
 */
function extractTextFromResponse(responseData: Record<string, unknown>): string {
  try {
    const data = responseData?.Data as Record<string, unknown> | undefined;
    if (!data) {
      return '';
    }

    // Primary: top-level Content field (all blocks joined)
    const topContent = data?.Content as string | undefined;
    if (topContent?.trim()) {
      return topContent.trim();
    }

    // Fallback: concatenate per sub-image content
    const subImages = data?.SubImages as Array<{ Content?: string }> | undefined;
    if (Array.isArray(subImages)) {
      const parts: string[] = [];
      for (const img of subImages) {
        if (img.Content?.trim()) {
          parts.push(img.Content.trim());
        }
      }
      if (parts.length > 0) {
        return parts.join('\n');
      }
    }

    // Legacy format fallback (prism_wordsInfo)
    const lines: string[] = [];
    const prismWordsInfo = data?.prism_wordsInfo as Array<{ word?: string }> | undefined;
    if (Array.isArray(prismWordsInfo)) {
      for (const word of prismWordsInfo) {
        if (word.word) {
          lines.push(word.word);
        }
      }
    }

    if (lines.length > 0) {
      return lines.join('\n');
    }

    return JSON.stringify(data, null, 2);
  } catch (e) {
    logger.error('[AliyunOCR] Failed to parse OCR response', e);
    return '';
  }
}

/**
 * Upload a file to Aliyun OCR (RecognizeAllText) and extract text.
 *
 * Uses ACS3-HMAC-SHA256 V3 signing with RPC-style request:
 *   - Query string: Type=Advanced&OutputFigure=true&... (sorted alphabetically)
 *   - Body: raw file binary (Buffer), Content-Type: application/octet-stream
 */
export const uploadAliyunOCR = async (
  context: AliyunOCRContext,
): Promise<MistralOCRUploadResult> => {
  try {
    const { accessKeyId, accessKeySecret } = await loadAliyunAuthConfig(context);

    // Read the raw file buffer (NOT base64, NOT form-encoded)
    const fileBuffer = readFileBuffer(context.file);
    const queryString = buildAliyunQueryString();

    const { url, headers } = signAliyunRequest({
      method: 'POST',
      canonicalQueryString: queryString,
      body: fileBuffer,
      accessKeyId,
      accessKeySecret,
    });

    logger.debug(
      `[AliyunOCR] Sending request to ${url} with body size ${fileBuffer.length} bytes`,
    );

    let response;
    try {
      response = await signedHttpsRequest({
        url,
        method: 'POST',
        headers,
        body: fileBuffer,
        timeout: 120000,
      });
    } catch (err) {
      logger.error(
        `[AliyunOCR] Network error for "${context.file.originalname}":`,
        err,
      );
      throw err;
    }

    if (response.status !== 200) {
      const errMsg = `Aliyun OCR API returned status ${response.status}: ${response.data.substring(0, 500)}`;
      logger.error(`[AliyunOCR] ${errMsg}`);
      throw new Error(errMsg);
    }

    let responseJson: Record<string, unknown>;
    try {
      responseJson = JSON.parse(response.data) as Record<string, unknown>;
    } catch {
      throw new Error(`Aliyun OCR returned non-JSON response: ${response.data.substring(0, 200)}`);
    }

    if (responseJson.Code) {
      throw new Error(
        `Aliyun OCR API error: ${String(responseJson.Code)} - ${String(responseJson.Message ?? '')}`,
      );
    }

    const text = extractTextFromResponse(responseJson);

    if (!text?.trim()) {
      throw new Error('No text found in Aliyun OCR response');
    }

    return {
      filename: context.file.originalname,
      bytes: Buffer.byteLength(text, 'utf8'),
      filepath: FileSources.aliyun_ocr,
      text,
      images: [],
    };
  } catch (error) {
    logger.error(
      `[AliyunOCR] OCR processing failed for "${context.file.originalname}":`,
      error,
    );
    throw error;
  }
};
