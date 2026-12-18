/* Client-side wrapper for Beast's Rust-owned Spotify OAuth and Web API commands.
   Only short-lived access tokens pass through the WebView, and only to the official SDK callback.
   Refresh tokens and Client Secrets never reach this file or the page. */

import { invokeTauri } from './core.js';

export const SPOTIFY_REDIRECT_URI = 'http://127.0.0.1:43879/callback';
export const SPOTIFY_CLIENT_ID_PATTERN = /^[a-fA-F0-9]{32}$/;

export function normalizeSdkError(error, fallback = 'Spotify could not complete that request.') {
  let code = 'error';
  let message = fallback;
  let retryAfter = null;
  if (error && typeof error === 'object') {
    if (typeof error.code === 'string' && error.code) code = error.code;
    if (typeof error.message === 'string' && error.message) message = error.message;
    if (Number.isFinite(Number(error.retryAfter))) retryAfter = Number(error.retryAfter);
  } else if (typeof error === 'string' && error.trim()) {
    const text = error.trim();
    const match = text.match(/^([A-Z_]+):\s*(.*)$/);
    if (match) {
      code = match[1].toLowerCase();
      message = match[2] || fallback;
    } else {
      message = text;
    }
  }
  return { code, message, retryAfter };
}

export async function sdkStatus() {
  return invokeTauri('spotify_sdk_status');
}

export async function sdkBeginAuth(clientId) {
  return invokeTauri('spotify_sdk_begin_auth', { clientId });
}

export async function sdkCancelAuth() {
  return invokeTauri('spotify_sdk_cancel_auth');
}

export async function sdkDisconnect() {
  return invokeTauri('spotify_sdk_disconnect');
}

export async function sdkAccessToken() {
  return invokeTauri('spotify_sdk_access_token');
}

export async function sdkApi(action, params = {}) {
  return invokeTauri('spotify_sdk_api', { action, params });
}
