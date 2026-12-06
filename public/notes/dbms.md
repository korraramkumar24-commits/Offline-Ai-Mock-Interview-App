---
title: Database Management Systems
level: beginner
language: en
---

# Database Management Systems

A database management system stores, organizes, and retrieves data while providing controls for concurrency, durability, and access. A relational database represents information in tables with rows and columns. A primary key uniquely identifies a row, and a foreign key connects related rows while supporting referential integrity. SQL is used to define schemas, query data, and perform inserts, updates, and deletes. Normalization reduces duplicated facts and update anomalies by separating entities into related tables.

Indexes help the database locate rows efficiently, but they consume storage and add work to writes. A transaction groups operations into a unit with atomicity, consistency, isolation, and durability properties. Isolation levels balance correctness and concurrency; weaker isolation may expose anomalies such as non-repeatable reads. Query plans reveal how the engine executes a query and whether it uses indexes or scans. Backups and recovery procedures protect data from hardware failures, accidental changes, and software defects.
