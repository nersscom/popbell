/** Append-only list of migrations. All timestamps are Unix epoch milliseconds, all days are UTC. */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

  CREATE TABLE sites (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    allowed_origins TEXT NOT NULL,          -- JSON string[]
    settings TEXT NOT NULL,                 -- JSON DeepPartial<SiteSettings>, merged over DEFAULT_SETTINGS
    kb_version INTEGER NOT NULL DEFAULT 1,  -- bumped on every knowledge change; part of the answer-cache key
    created_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE documents (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('page','text','file')),
    url TEXT,
    url_key TEXT,                           -- normalizeUrl(url); NULL for text and file
    title TEXT NOT NULL,
    content TEXT NOT NULL,                  -- clean Markdown
    headings TEXT NOT NULL DEFAULT '[]',    -- JSON string[]
    suggestions TEXT NOT NULL DEFAULT '[]', -- JSON string[], generated at ingest time
    content_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE UNIQUE INDEX documents_url ON documents(site_id, url_key) WHERE url_key IS NOT NULL;
  CREATE INDEX documents_site ON documents(site_id, updated_at DESC);

  -- Links found on indexed pages. Auto-learn only follows addresses the website itself makes public.
  CREATE TABLE page_links (
    doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    site_id TEXT NOT NULL,
    url_key TEXT NOT NULL,
    PRIMARY KEY (doc_id, url_key)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX page_links_key ON page_links(site_id, url_key);

  -- Pages the owner deleted: auto-learn leaves them out, a crawl started by the owner may bring them back.
  CREATE TABLE forgotten_pages (
    site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    url_key TEXT NOT NULL,
    PRIMARY KEY (site_id, url_key)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE chunks (
    id INTEGER PRIMARY KEY,
    doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    site_id TEXT NOT NULL,
    ord INTEGER NOT NULL,
    heading TEXT,                           -- "Parent › Child"
    text TEXT NOT NULL,
    embedding BLOB                          -- Float32Array, normalised; NULL without an embedding model
  ) STRICT;
  CREATE INDEX chunks_doc ON chunks(doc_id, ord);
  CREATE INDEX chunks_site ON chunks(site_id);
  -- rowid = chunks.id. Columns hold pre-tokenised text (see knowledge/tokenize.ts).
  CREATE VIRTUAL TABLE chunks_fts USING fts5(title, heading, body, tokenize = 'unicode61');
  -- Also fires for cascades, so deleting a document or a whole site leaves nothing behind in the index.
  CREATE TRIGGER chunks_fts_delete AFTER DELETE ON chunks BEGIN
    DELETE FROM chunks_fts WHERE rowid = old.id;
  END;

  CREATE TABLE faqs (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    question TEXT NOT NULL,
    variants TEXT NOT NULL DEFAULT '[]',
    answer TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    hits INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX faqs_site ON faqs(site_id);

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    ip_hash TEXT NOT NULL,                  -- keyed hash with a daily salt; raw IPs are never stored
    lang TEXT NOT NULL,
    first_page_url TEXT,
    blocked INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_active_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX sessions_site ON sessions(site_id, last_active_at DESC);

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    site_id TEXT NOT NULL,
    client_id TEXT,                         -- user messages only
    reply_to TEXT,                          -- assistant messages only: the user message id
    role TEXT NOT NULL CHECK (role IN ('user','assistant')),
    text TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('streaming','done','stopped','error')),
    mode TEXT,
    answered INTEGER,
    page_url TEXT,
    page_title TEXT,
    sources TEXT,                           -- JSON Source[]
    followups TEXT,                         -- JSON string[]
    rating INTEGER,
    rating_reason TEXT,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    first_token_ms INTEGER,
    total_ms INTEGER,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE UNIQUE INDEX messages_client ON messages(session_id, client_id) WHERE client_id IS NOT NULL;
  CREATE INDEX messages_session ON messages(session_id, created_at);
  CREATE INDEX messages_site ON messages(site_id, created_at);

  CREATE TABLE answer_cache (
    key TEXT PRIMARY KEY,
    site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    kb_version INTEGER NOT NULL,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX answer_cache_site ON answer_cache(site_id, kb_version);

  CREATE TABLE gaps (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    norm TEXT NOT NULL,                     -- normalised question, for grouping
    question TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 1,
    page_url TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','ignored')),
    last_at INTEGER NOT NULL,
    UNIQUE (site_id, norm)
  ) STRICT;

  CREATE TABLE contacts (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    name TEXT NOT NULL DEFAULT '',
    contact TEXT NOT NULL,
    message TEXT NOT NULL,
    page_url TEXT,
    read INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX contacts_site ON contacts(site_id, created_at DESC);

  CREATE TABLE usage_daily (
    site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    questions INTEGER NOT NULL DEFAULT 0,
    answered INTEGER NOT NULL DEFAULT 0,
    faq INTEGER NOT NULL DEFAULT 0,
    cache INTEGER NOT NULL DEFAULT 0,
    llm INTEGER NOT NULL DEFAULT 0,
    extractive INTEGER NOT NULL DEFAULT 0,
    blocked INTEGER NOT NULL DEFAULT 0,
    tokens INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (site_id, day)
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE crawl_jobs (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    data TEXT NOT NULL,                     -- JSON CrawlJob
    started_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX crawl_jobs_site ON crawl_jobs(site_id, started_at DESC);

  CREATE TABLE admin_sessions (
    id_hash TEXT PRIMARY KEY,               -- sha256 of the cookie value
    csrf TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
  `,
  /* 2: pages that may have been closed */ `
  -- Since when a page has only led elsewhere or asked for a login. NULL after a good read.
  ALTER TABLE documents ADD COLUMN closed_since INTEGER;
  `,
  /* 3: staff accounts, live support, prepared answers, files read in the background */ `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    login TEXT NOT NULL COLLATE NOCASE UNIQUE,
    name TEXT NOT NULL DEFAULT '',          -- shown to visitors in live conversations
    role TEXT NOT NULL CHECK (role IN ('owner','editor','agent')),
    password TEXT,                          -- scrypt; NULL until the invitation was used
    invite_hash TEXT,                       -- sha256 of a one-time code
    invite_expires INTEGER,
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER
  ) STRICT;
  -- Until now there was one password for the whole console. It becomes the first owner's.
  INSERT INTO users (id, login, role, password, created_at)
    SELECT 'usr_owner', 'admin', 'owner', value, unixepoch() * 1000 FROM kv WHERE key = 'admin.password';
  DELETE FROM kv WHERE key = 'admin.password';

  DROP TABLE admin_sessions;
  CREATE TABLE admin_sessions (
    id_hash TEXT PRIMARY KEY,               -- sha256 of the cookie value
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX admin_sessions_user ON admin_sessions(user_id);

  CREATE TABLE audit (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    user_name TEXT NOT NULL,                -- as it was then; the account may be gone
    user_login TEXT NOT NULL DEFAULT '',    -- people choose their name, but not this
    action TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT ''
  ) STRICT;
  CREATE INDEX audit_at ON audit(at DESC);

  -- NULL while the assistant answers.
  ALTER TABLE sessions ADD COLUMN human TEXT CHECK (human IN ('waiting','active'));
  ALTER TABLE sessions ADD COLUMN human_user TEXT REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE sessions ADD COLUMN human_since INTEGER;
  CREATE INDEX sessions_human ON sessions(human, human_since) WHERE human IS NOT NULL;
  CREATE INDEX sessions_human_user ON sessions(human_user) WHERE human_user IS NOT NULL;
  -- Staff messages and notices are assistant rows with mode 'human' or 'notice' and no reply_to. What a visitor
  -- writes to a person has mode 'human' too; questions to the assistant have none.
  ALTER TABLE messages ADD COLUMN author TEXT;
  ALTER TABLE messages ADD COLUMN offer_human INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE usage_daily ADD COLUMN human INTEGER NOT NULL DEFAULT 0;

  ALTER TABLE documents ADD COLUMN state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','reading','failed'));
  ALTER TABLE documents ADD COLUMN problem TEXT;           -- FileProblem
  ALTER TABLE documents ADD COLUMN progress TEXT;          -- "3/12" while a model reads its pictures
  ALTER TABLE documents ADD COLUMN file_name TEXT;         -- of an uploaded file; the same name replaces it
  ALTER TABLE documents ADD COLUMN read_by TEXT NOT NULL DEFAULT 'text' CHECK (read_by IN ('text','vision','browser'));
  ALTER TABLE documents ADD COLUMN own_suggestions INTEGER NOT NULL DEFAULT 0; -- 1: an administrator chose them

  ALTER TABLE faqs ADD COLUMN origin TEXT NOT NULL DEFAULT 'person' CHECK (origin IN ('person','ai'));
  ALTER TABLE faqs ADD COLUMN evidence TEXT NOT NULL DEFAULT '[]'; -- JSON Evidence[]
  -- What visitors can ask, whether or not there is an answer yet.
  CREATE TABLE prep_items (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    norm TEXT NOT NULL,                     -- normalised question
    question TEXT NOT NULL,
    variants TEXT NOT NULL DEFAULT '[]',    -- JSON string[], other phrasings
    topic TEXT NOT NULL DEFAULT '',
    -- "new" has not been worked on yet. The console does not see it.
    status TEXT NOT NULL CHECK (status IN ('new','answered','conflict','missing','unsure','ignored')),
    -- What the running or the next run still has to do with it.
    step TEXT CHECK (step IN ('sort','answer')),
    importance INTEGER NOT NULL DEFAULT 2,
    asked INTEGER NOT NULL DEFAULT 0,
    origin TEXT NOT NULL DEFAULT 'document' CHECK (origin IN ('document','visitor','live')),
    reason TEXT NOT NULL DEFAULT '',
    options TEXT NOT NULL DEFAULT '[]',     -- JSON PrepItem['options']
    found_in TEXT NOT NULL DEFAULT '[]',    -- JSON {doc, from, to}[]: the passages that raise it, by chunks.ord
    faq_id TEXT REFERENCES faqs(id) ON DELETE SET NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (site_id, norm)
  ) STRICT;
  CREATE INDEX prep_items_site ON prep_items(site_id, status, importance DESC);
  CREATE INDEX prep_items_faq ON prep_items(faq_id) WHERE faq_id IS NOT NULL;
  -- Links on known pages to origins that are not read.
  CREATE TABLE outside_links (
    doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    site_id TEXT NOT NULL,
    origin TEXT NOT NULL,
    url TEXT NOT NULL,
    text TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (doc_id, url)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX outside_links_origin ON outside_links(site_id, origin);
  -- What the model thinks of such an origin, and what the owner decided.
  CREATE TABLE prep_sources (
    site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    origin TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('suggested','useless','accepted','dismissed')),
    reason TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (site_id, origin)
  ) STRICT, WITHOUT ROWID;
  -- The version of each document that was read last.
  CREATE TABLE prep_documents (
    doc_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    content_hash TEXT NOT NULL,
    read_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE prep_runs (
    id TEXT PRIMARY KEY,
    site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    data TEXT NOT NULL,                     -- JSON PrepRun
    started_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX prep_runs_site ON prep_runs(site_id, started_at DESC);
  ALTER TABLE usage_daily ADD COLUMN prep_tokens INTEGER NOT NULL DEFAULT 0;
  `,
  /* 4: channels besides the website, visitors the owner's server vouches for */ `
  CREATE TABLE channels_seen (
    site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
    channel TEXT NOT NULL CHECK (channel IN ('web','page','wechat')),
    source TEXT NOT NULL,                   -- the website's origin, the AppID, or '' for the chat page
    first_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL,
    PRIMARY KEY (site_id, channel, source)
  ) STRICT, WITHOUT ROWID;

  ALTER TABLE sessions ADD COLUMN channel TEXT NOT NULL DEFAULT 'web' CHECK (channel IN ('web','page','wechat'));
  ALTER TABLE sessions ADD COLUMN user_id TEXT;
  ALTER TABLE sessions ADD COLUMN user_name TEXT;
  CREATE INDEX sessions_user ON sessions(site_id, user_id, last_active_at DESC) WHERE user_id IS NOT NULL;
  -- Raised to make the identity secret, which is derived from the server's own secret, a different one.
  ALTER TABLE sites ADD COLUMN identity_version INTEGER NOT NULL DEFAULT 1;
  `,
  /* 5: visitors who may become customers */ `
  -- Of an answer. 1: the question showed buying interest.
  ALTER TABLE messages ADD COLUMN interest INTEGER NOT NULL DEFAULT 0;
  -- Of an answer. 1: it asks for a way to reach the visitor, and they have not left one yet.
  ALTER TABLE messages ADD COLUMN offer_contact INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX messages_interest ON messages(site_id, created_at) WHERE interest = 1;
  -- 1: left after such a question. Then "read" says that somebody has got in touch.
  ALTER TABLE contacts ADD COLUMN lead INTEGER NOT NULL DEFAULT 0;
  `,
  /* 6: words are removed from the index in small steps, see knowledge/documents.ts */ `
  DROP TRIGGER chunks_fts_delete;
  `,
  /* 7: API keys */ `
  CREATE TABLE api_keys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,          -- sha256 of the key, which is random and not stored
    hint TEXT NOT NULL,                     -- the last characters of the key
    role TEXT NOT NULL CHECK (role IN ('owner','editor','agent')),
    -- Who made it. It never may more than this account.
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    allowed_ips TEXT NOT NULL DEFAULT '[]', -- JSON string[], see cleanNetwork(); empty: any address
    expires_at INTEGER,                     -- NULL: until it is deleted
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    last_used_ip TEXT
  ) STRICT;
  -- The name of the key that did it, as it was then. '' when the person did.
  ALTER TABLE audit ADD COLUMN key_name TEXT NOT NULL DEFAULT '';
  -- Names of keys can change and need not differ, and each key has its own share of the record. '' when a person did it.
  ALTER TABLE audit ADD COLUMN key_id TEXT NOT NULL DEFAULT '';
  CREATE INDEX audit_key ON audit(key_id, action, target, at);
  `,
  /* 8: what needs attention, for programs that look in now and then */ `
  -- See events.ts. Numbers are never used twice, so a place in this list stays right when old rows are deleted.
  CREATE TABLE events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    at INTEGER NOT NULL,
    site_id TEXT REFERENCES sites(id) ON DELETE CASCADE, -- NULL: the whole server
    -- The event stays when a visitor or the retention period removes the conversation.
    session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    ref TEXT,                               -- the contact, message, question, run, crawl or document
    data TEXT NOT NULL DEFAULT '{}'         -- JSON, only what is kept nowhere else, never a visitor's words
  ) STRICT;
  CREATE INDEX events_site ON events(site_id, type, at);
  CREATE INDEX events_session ON events(session_id) WHERE session_id IS NOT NULL;
  CREATE INDEX events_ref ON events(ref) WHERE ref IS NOT NULL;
  `,
];
