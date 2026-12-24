CREATE TABLE service (
	name TEXT PRIMARY KEY, url TEXT NOT NULL,
	every INT NOT NULL, retries INT NOT NULL, wait INT NOT NULL,
	up INT, since INT, code TEXT, ms INT, checked INT, -- up NULL = belum pernah dicek
	notified INT NOT NULL DEFAULT 1
);
-- Tanggal di depan supaya halaman cuma membaca baris di rentang yang tampil.
CREATE TABLE day (date TEXT, name TEXT, ok INT, total INT, PRIMARY KEY (date, name)) WITHOUT ROWID;
CREATE TABLE hour (date TEXT, name TEXT, ok INT, total INT, PRIMARY KEY (date, name)) WITHOUT ROWID;
