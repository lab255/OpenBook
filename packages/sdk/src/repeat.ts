import type {DataClient} from './client.js';
import {isPageTrashedError} from './pageTrash.js';
import {randomUUID} from './uuid.js';

/** What a library makes anew each time it is asked. */
type Creates = Pick<DataClient, 'savePage' | 'createRow' | 'createDatabase' | 'createComment' | 'createSuggestion'>;

/** The library has answered, and would say the same again. After anything else, such as a lost
 *  connection, nobody knows whether it has what was sent. */
export const isFinalAnswer = (error: unknown): boolean =>
  isPageTrashedError(error) || /request failed \(4(?!08|25|29)\d\d\b/.test(String(error));
const isTaken = (error: unknown): boolean => /request failed \(409\b/.test(String(error));

/** How long to wait before the same is sent once more by itself. */
const WAITS_MS = [200, 800];

/**
 * One action of a person that makes something, however often it is tried. What it makes first,
 * second and so on keeps its key from one try to the next, as long as it stays the same, so
 * the library doesn't make it twice if only its answer was lost.
 */
export class Repeat {
  private readonly made: {what: string; key: string}[] = [];
  private readonly kept: unknown[] = [];
  private nextMade = 0;
  private nextKept = 0;

  /** The action starts from the beginning. */
  again(): this {
    this.nextMade = this.nextKept = 0;
    return this;
  }

  /** What was found or chosen at the first try, such as a name or an id. */
  async keep<T>(find: () => T | Promise<T>): Promise<T> {
    const at = this.nextKept++;
    if (!(at in this.kept)) this.kept[at] = await find();
    return this.kept[at] as T;
  }

  /** The library, for this action. With `insist`, what gets no answer is sent again by itself. */
  through<C extends Partial<DataClient>>(client: C, insist = false): C {
    const of = client as unknown as DataClient;
    const isThere = async (id: string): Promise<boolean> => !of.getPage || (await of.getPage(id)) !== null;
    const make = <T extends {id: string}>(what: unknown[], send: (key: string, known: boolean) => Promise<T>, stays?: typeof isThere): Promise<T> =>
      this.make(JSON.stringify(what), insist ? WAITS_MS : [], send, stays);
    const creates: Creates = {
      savePage: (input) => input.id ? of.savePage(input)
        : make(['page', input], (key) => of.savePage({...input, idempotencyKey: key}), isThere),
      createRow: (databaseId, input) =>
        make(['row', databaseId, input], (key) => of.createRow(databaseId, input, {idempotencyKey: key}), isThere),
      // A page holds one database, so a second try looks for the first one there.
      createDatabase: (input) => make(['database', input], async (key, known) => {
        const id = input.id ?? key;
        const there = known ? await of.getPageDatabase(input.pageId) : null;
        return there?.id === id ? there : of.createDatabase({...input, id});
      }),
      createComment: (input) => make(['comment', input], (key) => {
        const id = input.id ?? key;
        return of.createComment({...input, id}).catch((error: unknown) => this.find(error, id, () => of.listComments(input.pageId)));
      }),
      createSuggestion: (input) => make(['suggestion', input], (key) => {
        const id = input.id ?? key;
        return of.createSuggestion({...input, id}).catch((error: unknown) => this.find(error, id, () => of.listSuggestions(input.pageId)));
      }),
    };
    return new Proxy(client, {
      get: (target, name) => {
        if (name in target && name in creates) return creates[name as keyof Creates];
        const value: unknown = Reflect.get(target, name, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  private async make<T extends {id: string}>(what: string, waits: number[], send: (key: string, known: boolean) => Promise<T>, stays?: (id: string) => Promise<boolean>): Promise<T> {
    const at = this.nextMade++;
    const before = this.made[at]?.what === what;
    if (!before) this.made[at] = {what, key: randomUUID()};
    const sent = async (known: boolean): Promise<T> => {
      for (let tries = 0; ; tries += 1) {
        try {
          return await send(this.made[at].key, known || tries > 0);
        } catch (error) {
          if (tries >= waits.length || isFinalAnswer(error)) throw error;
          await new Promise((done) => { setTimeout(done, waits[tries]); });
        }
      }
    };
    const made = await sent(before);
    if (!before || !stays || await stays(made.id)) return made;
    // Somebody has deleted it since, and now it is wanted again.
    this.made[at] = {what, key: randomUUID()};
    return sent(false);
  }

  /** A library says itself when somebody sends what it has from them. An older one only says that
   *  the id is taken, and nobody else knows an id that was made up here. */
  private async find<T extends {id: string}>(error: unknown, id: string, list: () => Promise<T[]>): Promise<T> {
    const there = isTaken(error) && (await list().catch(() => [])).find((one) => one.id === id);
    if (!there) throw error;
    return there;
  }
}
