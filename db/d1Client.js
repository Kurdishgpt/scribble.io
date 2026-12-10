const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const MIGRATION_PATH = path.join(__dirname, '..', 'migrations', '0001_create_rooms.sql');

const PLACEHOLDER_RE = /^(REPLACE_WITH|YOUR_|EXAMPLE|CHANGE_ME|NONE|NULL|UNDEFINED|TODO|<)/i;
const CF_ACCOUNT_ID_RE = /^[a-f0-9]{32}$/i;
const CF_UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function getRemoteD1Config() {
    const accountId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
    const databaseId = (process.env.CLOUDFLARE_D1_DATABASE_ID || '').trim();
    const apiToken = (process.env.CLOUDFLARE_API_TOKEN || '').trim();
    if (!accountId || !databaseId || !apiToken) {
        return null;
    }
    if (
        PLACEHOLDER_RE.test(accountId)
        || PLACEHOLDER_RE.test(databaseId)
        || PLACEHOLDER_RE.test(apiToken)
    ) {
        return null;
    }
    if (!CF_ACCOUNT_ID_RE.test(accountId) || !CF_UUID_RE.test(databaseId) || apiToken.length < 16 || /\s/.test(apiToken)) {
        return null;
    }
    return { accountId, databaseId, apiToken };
}

function isSqlLogicError(message = '') {
    return /UNIQUE constraint|FOREIGN KEY constraint|CHECK constraint|NOT NULL constraint|SQLITE_|syntax error|no such table|no such column/i.test(message);
}

function isRemoteFallbackError(status, message = '', err = null) {
    if (isSqlLogicError(message)) return false;
    if (status === 401 || status === 403) return true;
    if (
        /not valid or is not authorized|not authorized to access|invalid access token|authentication error|unable to authenticate|unknown account|account.*not valid|database.*not found|could not find.*database|d1.*not enabled/i.test(message)
    ) {
        return true;
    }
    if (err && (err.name === 'AbortError' || err.name === 'TimeoutError' || err.name === 'TypeError')) {
        return true;
    }
    if (/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN/i.test(message)) {
        return true;
    }
    return false;
}

/**
 * Remote Cloudflare D1 HTTP API client using strictly parameterized queries,
 * with automatic local SQLite fallback if remote Cloudflare credentials are
 * unauthorized, misconfigured, or unreachable.
 */
class RemoteCloudflareD1Client {
    constructor(config, options = {}) {
        this.config = config;
        this.mode = 'cloudflare-d1-rest';
        this.endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.accountId)}/d1/database/${encodeURIComponent(config.databaseId)}/query`;
        this.sqlitePath = options.sqlitePath || process.env.SQLITE_DB_PATH || path.join(__dirname, '..', 'data', 'wenakesh.sqlite');
        this.fetchImpl = options.fetchImpl || fetch;
        this._roomLocks = new Map();
        this._fallbackClient = null;
        this._fallbackActive = false;
        this._fallbackWarned = false;
    }

    _activateLocalFallback(reason = '') {
        if (!this._fallbackClient) {
            this._fallbackClient = new LocalSqliteD1Client(this.sqlitePath);
        }
        this._fallbackActive = true;
        this.mode = 'local-sqlite-d1-fallback';
        if (!this._fallbackWarned) {
            this._fallbackWarned = true;
            console.warn(`[D1] Remote Cloudflare D1 unavailable (${reason || 'unauthorized'}). Using local SQLite D1 fallback.`);
        }
        return this._fallbackClient;
    }

    async _executeQuery(sql, params = []) {
        let res;
        try {
            const init = {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${this.config.apiToken}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ sql, params }),
            };
            if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
                init.signal = AbortSignal.timeout(8000);
            }
            res = await this.fetchImpl(this.endpoint, init);
        } catch (err) {
            const msg = String(err && err.message ? err.message : err);
            if (isRemoteFallbackError(0, msg, err)) {
                const fallbackErr = new Error(msg);
                fallbackErr.shouldFallbackToLocal = true;
                throw fallbackErr;
            }
            throw err;
        }

        const payload = await res.json().catch(() => null);
        if (!res.ok || !payload || !payload.success) {
            const msg = payload && Array.isArray(payload.errors) && payload.errors[0]
                ? payload.errors[0].message
                : `Cloudflare D1 query failed with HTTP ${res.status}`;
            const err = new Error(msg);
            err.httpStatus = res.status;
            if (isRemoteFallbackError(res.status, msg, null)) {
                err.shouldFallbackToLocal = true;
            }
            throw err;
        }

        const firstResult = Array.isArray(payload.result) ? payload.result[0] : payload.result;
        return {
            results: (firstResult && firstResult.results) || [],
            meta: (firstResult && firstResult.meta) || { changes: 0 },
        };
    }

    prepare(sql) {
        const client = this;
        const makeBound = (boundParams) => {
            const runWithFallback = async (method) => {
                if (client._fallbackActive && client._fallbackClient) {
                    return client._fallbackClient.prepare(sql).bind(...boundParams)[method]();
                }
                try {
                    if (method === 'first') {
                        const { results } = await client._executeQuery(sql, boundParams);
                        return results.length > 0 ? results[0] : null;
                    }
                    return await client._executeQuery(sql, boundParams);
                } catch (err) {
                    if (err && err.shouldFallbackToLocal) {
                        const fb = client._activateLocalFallback(err.message);
                        return fb.prepare(sql).bind(...boundParams)[method]();
                    }
                    throw err;
                }
            };

            return {
                first() {
                    return runWithFallback('first');
                },
                all() {
                    return runWithFallback('all');
                },
                run() {
                    return runWithFallback('run');
                },
                _sql: sql,
                _params: boundParams,
            };
        };

        return {
            bind(...params) {
                return makeBound(params);
            },
            first() {
                return makeBound([]).first();
            },
            all() {
                return makeBound([]).all();
            },
            run() {
                return makeBound([]).run();
            },
        };
    }

    async batch(statements) {
        if (this._fallbackActive && this._fallbackClient) {
            const fbStmts = statements.map((s) => this._fallbackClient.prepare(s._sql).bind(...(s._params || [])));
            return this._fallbackClient.batch(fbStmts);
        }

        const outputs = [];
        for (let i = 0; i < statements.length; i += 1) {
            const stmt = statements[i];
            if (this._fallbackActive && this._fallbackClient) {
                const fbStmts = statements.map((s) => this._fallbackClient.prepare(s._sql).bind(...(s._params || [])));
                return this._fallbackClient.batch(fbStmts);
            }
            try {
                // eslint-disable-next-line no-await-in-loop
                outputs.push(await stmt.run());
            } catch (err) {
                if (err && err.shouldFallbackToLocal) {
                    const fb = this._activateLocalFallback(err.message);
                    const fbStmts = statements.map((s) => fb.prepare(s._sql).bind(...(s._params || [])));
                    return fb.batch(fbStmts);
                }
                throw err;
            }
        }
        return outputs;
    }

    async withRoomLock(roomKey, fn) {
        const key = String(roomKey || '__global__').toUpperCase();
        const prev = this._roomLocks.get(key) || Promise.resolve();
        let release;
        const gate = new Promise((resolve) => {
            release = resolve;
        });
        this._roomLocks.set(key, gate);
        await prev;
        try {
            return await fn();
        } finally {
            if (this._roomLocks.get(key) === gate) {
                this._roomLocks.delete(key);
            }
            release();
        }
    }

    close() {
        if (this._fallbackClient) {
            this._fallbackClient.close();
            this._fallbackClient = null;
        }
    }
}

/**
 * Local SQLite client backed by Node's built-in node:sqlite DatabaseSync
 * implementing the exact Cloudflare D1 prepare().bind().first()/all()/run() contract.
 */
class LocalSqliteD1Client {
    constructor(sqlitePath) {
        this.mode = 'local-sqlite-d1';
        this.sqlitePath = sqlitePath;
        this._roomLocks = new Map();

        if (sqlitePath !== ':memory:') {
            const dir = path.dirname(sqlitePath);
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }
        }

        this.db = new DatabaseSync(sqlitePath);
        this.db.exec('PRAGMA foreign_keys = ON;');
        this.db.exec('PRAGMA busy_timeout = 5000;');
        if (sqlitePath !== ':memory:') {
            this.db.exec('PRAGMA journal_mode = WAL;');
        }

        const migrationSql = fs.readFileSync(MIGRATION_PATH, 'utf8');
        this.db.exec(migrationSql);
    }

    prepare(sql) {
        const stmt = this.db.prepare(sql);
        const makeBound = (boundParams) => ({
            async first() {
                const row = stmt.get(...boundParams);
                return row || null;
            },
            async all() {
                const rows = stmt.all(...boundParams);
                return { results: rows || [], meta: { changes: 0 } };
            },
            async run() {
                const info = stmt.run(...boundParams);
                return {
                    results: [],
                    meta: {
                        changes: Number(info && info.changes) || 0,
                        last_row_id: info ? info.lastInsertRowid : undefined,
                    },
                };
            },
            _stmt: stmt,
            _params: boundParams,
        });

        return {
            bind(...params) {
                return makeBound(params);
            },
            first() {
                return makeBound([]).first();
            },
            all() {
                return makeBound([]).all();
            },
            run() {
                return makeBound([]).run();
            },
        };
    }

    async batch(statements) {
        this.db.exec('BEGIN IMMEDIATE');
        try {
            const outputs = [];
            for (const bound of statements) {
                // eslint-disable-next-line no-await-in-loop
                outputs.push(await bound.run());
            }
            this.db.exec('COMMIT');
            return outputs;
        } catch (err) {
            try {
                this.db.exec('ROLLBACK');
            } catch {
                // ignore rollback failure
            }
            throw err;
        }
    }

    async withRoomLock(roomKey, fn) {
        const key = String(roomKey || '__global__').toUpperCase();
        const prev = this._roomLocks.get(key) || Promise.resolve();
        let release;
        const gate = new Promise((resolve) => {
            release = resolve;
        });
        this._roomLocks.set(key, gate);
        await prev;
        try {
            return await fn();
        } finally {
            if (this._roomLocks.get(key) === gate) {
                this._roomLocks.delete(key);
            }
            release();
        }
    }

    close() {
        if (this.db) {
            this.db.close();
            this.db = null;
        }
    }
}

function createD1Client(options = {}) {
    const defaultPath = path.join(__dirname, '..', 'data', 'wenakesh.sqlite');
    const sqlitePath = options.sqlitePath || process.env.SQLITE_DB_PATH || defaultPath;
    if (!options.forceLocal) {
        const remote = getRemoteD1Config();
        if (remote) {
            return new RemoteCloudflareD1Client(remote, {
                sqlitePath,
                fetchImpl: options.fetchImpl,
            });
        }
    }
    return new LocalSqliteD1Client(sqlitePath);
}

let sharedClient = null;

function getSharedD1Client() {
    if (!sharedClient) {
        sharedClient = createD1Client();
    }
    return sharedClient;
}

module.exports = {
    createD1Client,
    getSharedD1Client,
    getRemoteD1Config,
    LocalSqliteD1Client,
    RemoteCloudflareD1Client,
};
