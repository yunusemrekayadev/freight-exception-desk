CREATE TABLE IF NOT EXISTS carrier_events (
    id uuid PRIMARY KEY,
    carrier varchar(24) NOT NULL CHECK (carrier IN ('atlas','northstar','harbor')),
    external_id varchar(80) NOT NULL,
    tracking varchar(40) NOT NULL,
    type varchar(12) NOT NULL CHECK (type IN ('delayed','damaged','misrouted')),
    origin varchar(24) NOT NULL,
    destination varchar(24) NOT NULL,
    received_at timestamptz NOT NULL,
    UNIQUE (carrier, external_id)
);

CREATE TABLE IF NOT EXISTS exceptions (
    id uuid PRIMARY KEY REFERENCES carrier_events(id),
    reference bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    priority varchar(8) NOT NULL CHECK (priority IN ('high','normal')),
    state varchar(12) NOT NULL DEFAULT 'open' CHECK (state IN ('open','assigned','resolved')),
    assignee varchar(24) CHECK (assignee IN ('deniz','mira','alex')),
    deadline timestamptz NOT NULL,
    escalated_at timestamptz,
    resolved_at timestamptz,
    revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
    CHECK ((state = 'open') = (assignee IS NULL)),
    CHECK ((state = 'resolved') = (resolved_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS exceptions_due ON exceptions(deadline, id)
    WHERE state <> 'resolved' AND escalated_at IS NULL;

CREATE TABLE IF NOT EXISTS activities (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    exception_id uuid NOT NULL REFERENCES exceptions(id),
    actor varchar(24) NOT NULL,
    kind varchar(12) NOT NULL CHECK (kind IN ('received','assigned','resolved','escalated')),
    note varchar(800) NOT NULL DEFAULT '',
    recorded_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS activities_by_exception ON activities(exception_id, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS escalated_once ON activities(exception_id) WHERE kind='escalated';
ALTER TABLE activities ADD COLUMN IF NOT EXISTS assignee varchar(24)
    CHECK (assignee IS NULL OR (kind = 'assigned' AND assignee IN ('deniz','mira','alex')));
