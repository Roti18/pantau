-- Storage API ada di server sendiri, jadi dicek lebih sering.
INSERT INTO service (name, url, every, retries, wait) VALUES
	('Portfolio', 'https://www.rynds.my.id/', 10, 2, 5),
	('Lament', 'https://lament.rynds.my.id/', 10, 2, 5),
	('Lament Admin', 'https://dash.lament.rynds.my.id/', 10, 2, 5),
	('Lament Docs', 'https://docs.lament.rynds.my.id/', 10, 2, 5),
	('Lament API', 'https://api.lament.rynds.my.id/health', 10, 2, 5),
	('LumbungFS', 'https://lumbungfs.rynds.my.id/', 10, 2, 5),
	('Storage', 'https://storage.rynds.my.id/', 10, 2, 5),
	('Storage API', 'https://api-storage.rynds.my.id/health', 5, 2, 5);
