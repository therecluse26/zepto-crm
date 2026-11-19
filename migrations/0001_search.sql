-- Full-text search with FTS5. Written by hand: drizzle-kit does not know virtual tables or triggers.
--
-- Each FTS table is an "external content" table. It stores only the search index and reads the text from
-- the base table through the integer `pk`. Triggers keep the index current.
-- An update trigger fires only when a text column changes, so a stage move or an owner change writes
-- nothing to the index.
--
-- To build an index again: INSERT INTO people_fts(people_fts) VALUES ('rebuild');

CREATE VIRTUAL TABLE people_fts USING fts5(
  firstName, lastName, email, phone, title,
  content='people', content_rowid='pk', tokenize='unicode61 remove_diacritics 2'
);
--> statement-breakpoint
CREATE TRIGGER people_fts_ai AFTER INSERT ON people BEGIN
  INSERT INTO people_fts(rowid, firstName, lastName, email, phone, title)
  VALUES (new.pk, new.firstName, new.lastName, new.email, new.phone, new.title);
END;
--> statement-breakpoint
CREATE TRIGGER people_fts_ad AFTER DELETE ON people BEGIN
  INSERT INTO people_fts(people_fts, rowid, firstName, lastName, email, phone, title)
  VALUES ('delete', old.pk, old.firstName, old.lastName, old.email, old.phone, old.title);
END;
--> statement-breakpoint
CREATE TRIGGER people_fts_au AFTER UPDATE OF firstName, lastName, email, phone, title ON people BEGIN
  INSERT INTO people_fts(people_fts, rowid, firstName, lastName, email, phone, title)
  VALUES ('delete', old.pk, old.firstName, old.lastName, old.email, old.phone, old.title);
  INSERT INTO people_fts(rowid, firstName, lastName, email, phone, title)
  VALUES (new.pk, new.firstName, new.lastName, new.email, new.phone, new.title);
END;
--> statement-breakpoint

CREATE VIRTUAL TABLE companies_fts USING fts5(
  name, domain,
  content='companies', content_rowid='pk', tokenize='unicode61 remove_diacritics 2'
);
--> statement-breakpoint
CREATE TRIGGER companies_fts_ai AFTER INSERT ON companies BEGIN
  INSERT INTO companies_fts(rowid, name, domain) VALUES (new.pk, new.name, new.domain);
END;
--> statement-breakpoint
CREATE TRIGGER companies_fts_ad AFTER DELETE ON companies BEGIN
  INSERT INTO companies_fts(companies_fts, rowid, name, domain) VALUES ('delete', old.pk, old.name, old.domain);
END;
--> statement-breakpoint
CREATE TRIGGER companies_fts_au AFTER UPDATE OF name, domain ON companies BEGIN
  INSERT INTO companies_fts(companies_fts, rowid, name, domain) VALUES ('delete', old.pk, old.name, old.domain);
  INSERT INTO companies_fts(rowid, name, domain) VALUES (new.pk, new.name, new.domain);
END;
--> statement-breakpoint

CREATE VIRTUAL TABLE deals_fts USING fts5(
  name,
  content='deals', content_rowid='pk', tokenize='unicode61 remove_diacritics 2'
);
--> statement-breakpoint
CREATE TRIGGER deals_fts_ai AFTER INSERT ON deals BEGIN
  INSERT INTO deals_fts(rowid, name) VALUES (new.pk, new.name);
END;
--> statement-breakpoint
CREATE TRIGGER deals_fts_ad AFTER DELETE ON deals BEGIN
  INSERT INTO deals_fts(deals_fts, rowid, name) VALUES ('delete', old.pk, old.name);
END;
--> statement-breakpoint
CREATE TRIGGER deals_fts_au AFTER UPDATE OF name ON deals BEGIN
  INSERT INTO deals_fts(deals_fts, rowid, name) VALUES ('delete', old.pk, old.name);
  INSERT INTO deals_fts(rowid, name) VALUES (new.pk, new.name);
END;
--> statement-breakpoint

-- Only notes, calls, meetings and emails are searchable. System rows write nothing here.
-- The index holds the first 20,000 characters of a body, to limit the cost of one long email.
CREATE VIRTUAL TABLE activity_fts USING fts5(
  title, body,
  content='activity', content_rowid='pk', tokenize='unicode61 remove_diacritics 2'
);
--> statement-breakpoint
CREATE TRIGGER activity_fts_ai AFTER INSERT ON activity
WHEN new.kind IN ('note', 'call', 'meeting', 'email') BEGIN
  INSERT INTO activity_fts(rowid, title, body) VALUES (new.pk, new.title, substr(new.body, 1, 20000));
END;
--> statement-breakpoint
CREATE TRIGGER activity_fts_ad AFTER DELETE ON activity
WHEN old.kind IN ('note', 'call', 'meeting', 'email') BEGIN
  INSERT INTO activity_fts(activity_fts, rowid, title, body)
  VALUES ('delete', old.pk, old.title, substr(old.body, 1, 20000));
END;
--> statement-breakpoint
CREATE TRIGGER activity_fts_au AFTER UPDATE OF title, body ON activity
WHEN old.kind IN ('note', 'call', 'meeting', 'email') BEGIN
  INSERT INTO activity_fts(activity_fts, rowid, title, body)
  VALUES ('delete', old.pk, old.title, substr(old.body, 1, 20000));
  INSERT INTO activity_fts(rowid, title, body) VALUES (new.pk, new.title, substr(new.body, 1, 20000));
END;
