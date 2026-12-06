import { AppError, type ChatApi, type ID } from '../../contracts';
import type { EventBus } from '../../contracts/events';
import { ChatRepo } from '../core/ChatRepo';
import { NoteRepo } from '../core/NoteRepo';
import type { DecryptedChunk, DecryptedNoteSet } from '../core/NoteRepo';
import { answerWithRules, type ChatChunk, type ChatSource } from './RuleEngine';

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function toChatChunks(chunks: DecryptedChunk[]): ChatChunk[] {
  return chunks.map((chunk) => ({
    ...chunk,
    noteSetId: chunk.noteSetId,
    heading_path: chunk.heading_path,
  }));
}

function toSources(noteSets: DecryptedNoteSet[]): ChatSource[] {
  return noteSets.map(({ id, title }) => ({ id, title }));
}

export class ChatService implements ChatApi {
  private readonly repo: ChatRepo;
  private readonly notes: NoteRepo;
  private readonly events: EventBus;

  constructor(events: EventBus, repo = new ChatRepo(), notes = new NoteRepo()) {
    this.events = events;
    this.repo = repo;
    this.notes = notes;
  }

  newThread(): Promise<ID> {
    return this.repo.newThread();
  }

  async send(threadId: ID, text: string): Promise<{ messageId: ID }> {
    const message = text.trim();
    if (!message) throw new AppError('VALIDATION', 'Chat message cannot be empty');
    if (message.length > 4_000) {
      throw new AppError('VALIDATION', 'Chat messages cannot exceed 4,000 characters');
    }
    await this.repo.addMessage(threadId, 'user', message);
    const [chunks, noteSets] = await Promise.all([
      this.notes.listChunks(),
      this.notes.listNoteSets(),
    ]);
    const response = answerWithRules(message, toChatChunks(chunks), toSources(noteSets));
    const messageId = await this.repo.addMessage(
      threadId,
      'assistant',
      response.text,
      response.sources,
    );
    void this.streamResponse(threadId, messageId, response.text);
    return { messageId };
  }

  async history(threadId: ID): Promise<Awaited<ReturnType<ChatApi['history']>>> {
    return (await this.repo.history(threadId)).map((message) => ({
      id: message.id,
      role: message.role,
      content: message.content,
      sources: message.sources,
      createdAt: message.createdAt,
    }));
  }

  engine(): 'rules' | 'llm' {
    return 'rules';
  }

  private async streamResponse(threadId: ID, messageId: ID, text: string): Promise<void> {
    try {
      const tokens = text.match(/\S+\s*/g) ?? [];
      for (const token of tokens) {
        await wait(30);
        this.events.emit('CHAT_TOKEN', { threadId, messageId, token, done: false });
      }
      this.events.emit('CHAT_TOKEN', { threadId, messageId, token: '', done: true });
    } catch {
      this.events.emit('ERROR', {
        code: 'INTERNAL',
        message: 'Chat response streaming failed',
      });
      this.events.emit('CHAT_TOKEN', { threadId, messageId, token: '', done: true });
    }
  }
}
