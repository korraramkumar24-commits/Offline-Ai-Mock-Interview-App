export const bundledPrebuiltNotes = {
  'java-basics.md': `---
title: Java Basics
level: beginner
language: en
---

# Java Basics

Java is a statically typed, object-oriented language that runs on the Java Virtual Machine. Source code is compiled into bytecode, which can run on different operating systems that provide a compatible JVM. Classes define state and behavior, objects are instances of classes, and interfaces describe capabilities that classes can implement. Encapsulation keeps implementation details behind well-defined methods, while inheritance and composition provide different ways to reuse behavior.

The Java runtime manages memory with garbage collection, but developers still need to understand object lifetimes and avoid retaining unused references. Collections such as List, Set, and Map provide standard data structures. Generics add compile-time type information to collections and reusable APIs. Exceptions represent error conditions and should be handled at the layer that can respond meaningfully. Modern Java also includes records, streams, and lambda expressions, which can make data-oriented code more concise when used clearly.`,
  'python-basics.md': `---
title: Python Basics
level: beginner
language: en
---

# Python Basics

Python is a high-level, dynamically typed language whose syntax emphasizes readable code. Variables refer to objects, and names do not declare a fixed type. Lists preserve order and allow changes, tuples are immutable sequences, dictionaries map keys to values, and sets keep unique values. Functions are first-class objects and can accept default, keyword, and variadic arguments. A module groups reusable definitions, while a package organizes related modules.

Exceptions provide structured error handling with try, except, else, and finally blocks. Iterators produce values on demand, and generators use yield to create lazy sequences that can reduce memory use. A virtual environment isolates project dependencies, and a requirements file or project manifest records packages needed for reproducibility. Python code should follow consistent formatting, use descriptive names, and include tests for important behavior. Type hints document expected values and help static tools find mistakes, though they do not enforce types at runtime.`,
  'dbms.md': `---
title: Database Management Systems
level: beginner
language: en
---

# Database Management Systems

A database management system stores, organizes, and retrieves data while providing controls for concurrency, durability, and access. A relational database represents information in tables with rows and columns. A primary key uniquely identifies a row, and a foreign key connects related rows while supporting referential integrity. SQL is used to define schemas, query data, and perform inserts, updates, and deletes. Normalization reduces duplicated facts and update anomalies by separating entities into related tables.

Indexes help the database locate rows efficiently, but they consume storage and add work to writes. A transaction groups operations into a unit with atomicity, consistency, isolation, and durability properties. Isolation levels balance correctness and concurrency; weaker isolation may expose anomalies such as non-repeatable reads. Query plans reveal how the engine executes a query and whether it uses indexes or scans. Backups and recovery procedures protect data from hardware failures, accidental changes, and software defects.`,
  'os-basics.md': `---
title: Operating System Basics
level: beginner
language: en
---

# Operating System Basics

An operating system manages hardware resources and provides services to applications. A process is a running program with its own address space and resources. A thread is an execution path inside a process and shares much of that process state. The scheduler allocates CPU time among runnable threads. Context switching saves one execution state and restores another, enabling multitasking but adding overhead. Synchronization tools such as mutexes and semaphores coordinate access to shared state.

Virtual memory gives processes a protected address space and maps virtual pages to physical memory or storage. The operating system handles page faults when a needed page is not currently resident. A file system organizes persistent data into named files and directories and manages permissions. System calls provide a controlled interface between user programs and the kernel. Deadlocks can occur when processes wait indefinitely for resources held by one another; prevention, avoidance, detection, and recovery are common strategies for addressing them.`,
  'hr-common.md': `---
title: Common HR Interview Topics
level: beginner
language: en
---

# Common HR Interview Topics

Behavioral interview answers are clearer when they describe a specific situation, the responsibility involved, the actions taken, and the outcome. The STAR structure is a practical outline, not a script: keep the situation and task brief, explain personal actions precisely, and finish with measurable or observable results. Use "I" to describe individual contributions and "we" to acknowledge team work. Protect private information and avoid blaming colleagues when discussing a disagreement or setback.

For a question about strengths, connect a real capability to a relevant example and explain its value to the role. For a weakness, choose a genuine development area and describe concrete steps taken to improve it. When discussing a challenge, show how you clarified the goal, communicated with stakeholders, and adapted based on evidence. Questions about motivation should connect the role's work to your interests and experience. A thoughtful closing question can ask about team priorities, success measures, or the next steps in the hiring process.`,
  'communication-basics.md': `---
title: Communication Basics
level: beginner
language: en
---

# Communication Basics

Effective communication starts by identifying the audience, purpose, and decision or action the message should support. Organize complex explanations around a short main point, then add evidence, an example, and relevant caveats. Use concrete language and define specialized terms before relying on them. In a technical discussion, distinguish observed facts from assumptions and explain how measurements support a conclusion. Pausing briefly to structure an answer is usually clearer than filling silence with unrelated details.

Active listening means attending to the speaker, checking understanding, and responding to the concern actually raised. Ask a focused clarifying question when scope or constraints are uncertain. In written communication, use headings and short paragraphs to make information easy to scan. In a disagreement, describe the shared goal, compare evidence, and offer a testable next step. Feedback is most useful when it is specific, timely, respectful, and focused on behavior or outcomes rather than personal traits.`,
} as const;
