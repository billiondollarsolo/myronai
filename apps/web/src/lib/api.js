/**
 * Thin fetch wrapper for the MyronAI API. Credentials are sent so the human
 * session cookie authenticates requests; the same client works for any future
 * API-key-in-localStorage scenarios.
 */
const BASE = import.meta.env.VITE_API_URL ?? "";
export class ApiError extends Error {
    status;
    code;
    details;
    constructor(status, code, message, details) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }
}
async function request(path, opts = {}) {
    const { body, idempotencyKey, headers, ...rest } = opts;
    const res = await fetch(`${BASE}${path}`, {
        ...rest,
        headers: {
            "content-type": "application/json",
            ...(body !== undefined ? { "content-type": "application/json" } : {}),
            ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
            ...headers,
        },
        credentials: "include",
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) {
        const err = json?.error ?? { code: "unknown", message: res.statusText };
        throw new ApiError(res.status, err.code, err.message, err.details);
    }
    return json;
}
export const api = {
    get: (path, opts) => request(path, { ...opts, method: "GET" }),
    post: (path, body, opts) => request(path, { ...opts, method: "POST", body }),
    patch: (path, body, opts) => request(path, { ...opts, method: "PATCH", body }),
    put: (path, body, opts) => request(path, { ...opts, method: "PUT", body }),
    delete: (path, opts) => request(path, { ...opts, method: "DELETE" }),
};
