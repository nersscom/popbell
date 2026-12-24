import { beforeEach, describe, expect, it } from 'vitest';
import { createWorld, hit, says } from './fakes.ts';

let world: ReturnType<typeof createWorld>;
beforeEach(() => {
  world = createWorld();
  world.knowledge.hits = [hit({ text: 'G2 烘焙机售价 12800 元，下单后 3 天发货。' })];
  world.llm.script = says('G2 售价 12800 元 [1]。');
});

const interests = () =>
  world.db
    .prepare("SELECT interest FROM messages WHERE role = 'assistant' ORDER BY rowid")
    .all()
    .map((row) => row.interest);
const leaveContact = (session = 'ses_1') =>
  world.db
    .prepare(
      "INSERT INTO contacts (id, site_id, session_id, contact, message, created_at) VALUES (?, 'site_1', ?, 'x', '', 0)",
    )
    .run(crypto.randomUUID(), session);

describe('asking a possible buyer for a contact', () => {
  it('comes below the answer, once in a conversation', async () => {
    const first = await world.answer('G2 多少钱');
    expect(first.message).toMatchObject({ offerContact: true, answered: true, mode: 'llm' });
    expect(first.message.text).toContain('12800');
    // Only the finished message says so: nothing distracts from the answer while it is written.
    expect(JSON.stringify(first.events.slice(0, -1))).not.toContain('offerContact');
    expect((await world.answer('有货吗')).message.offerContact).toBeUndefined();
    expect((await world.answer('保修多久')).message.offerContact).toBeUndefined();
    expect(interests()).toEqual([1, 1, 0]);
    const elsewhere = world.newSession('ses_2');
    expect((await world.answer('有货吗', { session: elsewhere })).message.offerContact).toBe(true);
  });

  it('comes again when a buyer gets no answer, until there is a contact', async () => {
    await world.answer('G2 多少钱');
    world.knowledge.hits = [];
    world.llm.ready = false;
    const missed = await world.answer('可以定制颜色吗');
    expect(missed.message).toMatchObject({ offerContact: true, answered: false });
    expect(missed.message.text).toContain('我们来答复你');
    expect((await world.answer('颜色有哪些')).message.text).toContain('换个说法');
    leaveContact();
    const later = await world.answer('能批发吗');
    expect(later.message.offerContact).toBeUndefined();
    expect(later.message.text).toContain('换个说法');
  });

  it('works for prepared and cached answers and quotes as well', async () => {
    world.llm.ready = false;
    expect((await world.answer('G2 多少钱')).message).toMatchObject({
      mode: 'extractive',
      offerContact: true,
    });
    world.llm.ready = true;
    await world.answer('G2 多少钱', { session: world.newSession('ses_2') });
    const cached = await world.answer('G2 多少钱', { session: world.newSession('ses_3') });
    expect(cached.message).toMatchObject({ mode: 'cache', offerContact: true });
  });

  it('does not come for what has nothing to do with the website', async () => {
    world.llm.script = says('UNRELATED');
    const { message } = await world.answer('比特币多少钱');
    expect(message.answered).toBe(true);
    expect(message.offerContact).toBeUndefined();
    expect(interests()).toEqual([0]);
  });

  it('can be switched off, and interest still counts', async () => {
    world.site.settings.behavior.leads.enabled = false;
    expect((await world.answer('G2 多少钱')).message.offerContact).toBeUndefined();
    expect(interests()).toEqual([1]);
  });

  it('comes with a repair as well when they typed their number, but that is no buying interest', async () => {
    const { message } = await world.answer('机器坏了，打我 13800138000');
    expect(message.offerContact).toBe(true);
    expect(interests()).toEqual([0]);
  });

  it('lets visitors confirm the contact they typed, which is masked in the conversation', async () => {
    const given = await world.answer('我的电话是 13800138000');
    expect(given.message).toMatchObject({ offerContact: true, answered: true, mode: 'none', followups: [] });
    expect(given.message.text).toContain('核对');
    leaveContact();
    const mixed = await world.answer('G2 有货吗？打我 13900139000');
    expect(mixed.message).toMatchObject({ offerContact: true, mode: 'llm' });
    const { text } = world.db.prepare('SELECT group_concat(text) AS text FROM messages').get()!;
    expect(text).toContain('[phone]');
    expect(text).not.toMatch(/13[89]00/);
  });
});
