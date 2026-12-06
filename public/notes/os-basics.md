---
title: Operating System Basics
level: beginner
language: en
---

# Operating System Basics

An operating system manages hardware resources and provides services to applications. A process is a running program with its own address space and resources. A thread is an execution path inside a process and shares much of that process state. The scheduler allocates CPU time among runnable threads. Context switching saves one execution state and restores another, enabling multitasking but adding overhead. Synchronization tools such as mutexes and semaphores coordinate access to shared state.

Virtual memory gives processes a protected address space and maps virtual pages to physical memory or storage. The operating system handles page faults when a needed page is not currently resident. A file system organizes persistent data into named files and directories and manages permissions. System calls provide a controlled interface between user programs and the kernel. Deadlocks can occur when processes wait indefinitely for resources held by one another; prevention, avoidance, detection, and recovery are common strategies for addressing them.
