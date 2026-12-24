import { describe, expect, it } from 'vitest';
import { CONDITIONS } from '../model/entryConditions';
import { systemPrompt } from './prompt';
import { DESTRUCTIVE, TOOL_DEFS } from './tools';

describe('systemPrompt', () => {
  const prompt = systemPrompt();

  it('mentions none of WorkflowStudio\'s removed drawing and document notions', () => {
    // 'bend' is no longer among them: Studio's bend points are gone, but a wire bent by dragging is Acto's own [user, 2026-11-29]
    for (const word of ['junction', 'hub', 'open_workflow', 'activate']) expect(prompt.toLowerCase()).not.toContain(word);
  });

  it("takes a pasted Output failure line as a request to resolve it, by the id, with save, start and stop left to the user's buttons [user, 2026-12-01]", () => {
    expect(prompt).toMatch(/# Output failure lines/);
    expect(prompt).toMatch(/find the entity by its id, never by its name/);
    expect(prompt).toMatch(/may name several rows .*find each one by its own id/);
    expect(prompt).toMatch(/When the fix ends in push, start or stop, call that tool once the rest is done: Acto asks the user with buttons, and their answer is the final approval/);
    expect(prompt).toMatch(/A fix marked "\(yours: the chat cannot do this\)" is not yours/);
    expect(prompt).toMatch(/9\. Never push, start or stop on your own: only when the user asked for that in this conversation, or sent an Output failure line whose fix ends in it/);
  });
  it('says a cache line bends the same way, with bend_cache_line, and where read_board shows its bends', () => {
    expect(prompt).toMatch(/dashed line to a cache bends the same way, with bend_cache_line/);
    expect(prompt).toMatch(/read_board gives a workflow's bent lines under cacheBends/);
  });
  it('says a bend is layout only, that the chat never bends a wire unasked, and where read_board shows bends', () => {
    expect(prompt).toMatch(/A bend is layout only/);
    expect(prompt).toMatch(/never bend or straighten a wire the user did not ask about/);
    expect(prompt).toMatch(/read_board gives each step's bent wires under bends/);
  });

  it('teaches the new Start: cache upload, no restart in one call, and what check_workflow cannot see', () => {
    expect(prompt).toMatch(/uploads every linked cache to L2/);
    expect(prompt).toMatch(/refuses a workflow that runs or is being started/);
    expect(prompt).toMatch(/at most 4 min/);
    expect(prompt).toMatch(/stop, wait for its result to say Stopped, then start: two calls, each asked; never present it as one restart/);
    expect(prompt).toMatch(/check_workflow lists every problem except a cache that did not upload and a workflow that runs, which only a Start reports: quote the Start's own lines/);
    expect(prompt).toMatch(/Redis is out of memory.*the fix is the user's.*do not remove items or unlink the cache unless the user asks/);
  });

  it('has no line that contradicts the new Start', () => {
    expect(prompt).not.toContain('act at once');
    expect(prompt).not.toMatch(/check_workflow for a refused Start, which lists every problem/);
    expect(prompt).toMatch(/check_workflow for a refused Start: it lists every problem it can check, but not a cache that did not upload or a workflow that runs/);
  });

  it('names every family and every destructive tool, and says they ask the user', () => {
    for (const c of CONDITIONS) expect(prompt).toContain(c.name);
    for (const name of DESTRUCTIVE) expect(prompt).toContain(name);
    expect(prompt).toMatch(/asks the user/);
  });

  it('teaches the shared graph and the workflow circle in three sentences, then the tools', () => {
    const model = prompt.split('\n').find((l) => /shared graph/i.test(l)) ?? '';
    expect(model.match(/[.!?](\s|$)/g)).toHaveLength(3);
    expect(prompt).toMatch(/a workflow is a circle/i);
    expect(prompt).toMatch(/entry steps/i);
    expect(prompt).toMatch(/board-wide, all or nothing/);
    expect(prompt).toMatch(/pull brings in what changed in BaseAPI elsewhere, merged field by field/);
    expect(prompt).toMatch(/free style/); // Save checks only the design rules [user, 2026-11-23 rev 2]
    expect(prompt).toMatch(/Start refuses/);
    expect(prompt).toMatch(/always has a processor/);
    expect(prompt).toMatch(/entry condition/);
    expect(prompt).toMatch(/workflow_id/);
  });

  it('says points are layout only and has no rotate rule', () => {
    expect(prompt).toMatch(/points are layout only: never move them unasked/i);
    expect(prompt).not.toMatch(/rotat/i);
  });

  it('names every tool', () => {
    for (const t of TOOL_DEFS) expect(prompt).toContain(t.name);
    for (const name of ['list_workflows', 'read_board', 'read_entity', 'read_output', 'list_processors', 'list_caches', 'list_schemas', 'new_workflow', 'add_step', 'add_cache', 'connect', 'disconnect', 'set_entry', 'remove_entry', 'set_entry_cron', 'link_cache', 'unlink_cache', 'set_field', 'set_payload', 'remove_assignment', 'set_processor', 'move_blocks', 'pick', 'copy', 'paste', 'delete_picked', 'delete_workflow', 'push', 'pull', 'keep_mine', 'undo', 'redo', 'start', 'stop', 'list_ghosts', 'read_selection', 'restore_ghosts', 'remove_ghosts', 'take_stored', 'check_workflow', 'set_shown', 'read_shown', 'bend_wire', 'bend_cache_line', 'set_line_points', 'bend_entry']) {
      expect(TOOL_DEFS.map((t) => t.name)).toContain(name);
      expect(prompt).toContain(name);
    }
    expect(TOOL_DEFS).toHaveLength(49);
  });

  it('says once that a workflow is scheduled only by its entry arrows, and names no workflow cron', () => {
    expect(prompt.match(/scheduled only by its entry arrows/g)).toHaveLength(1);
    expect(prompt).not.toMatch(/workflow's cron|its own cron|overrides the workflow/);
  });
  it('has no manual run and states the entry cron format once', () => {
    expect(prompt).not.toMatch(/by hand/);
    expect(prompt.match(/6 with seconds first/g)).toHaveLength(1);
    expect(prompt).toContain('never fires');
    expect(prompt).toContain('one correlation id');
  });
  it('has none of the redundant lines (2026-11-18 rule audit): each rule is said once', () => {
    expect(prompt).not.toMatch(/smooth curve/);
    expect(prompt).not.toMatch(/Acto asks the user first/);
    expect(prompt).not.toMatch(/Save, start and stop only when asked/);
    expect(prompt.match(/Never push, start or stop on your own/g)).toHaveLength(1);
    expect(prompt).toMatch(/Never pick one on your own/);
  });

  it('states the selection and Inspector rules, the cache root rule and the ghost and Take stored tools', () => {
    expect(prompt).toMatch(/Ctrl\+click toggles/);
    expect(prompt).toMatch(/one or more workflows and exactly one step that every one of their streams holds, Step and Processor with one tab under Step per workflow/);
    expect(prompt).toMatch(/if any of them does not hold the step, the numbered pick list/);
    expect(prompt).toMatch(/BaseAPI refuses to save a cache without a root/);
    expect(prompt).toMatch(/restore_ghosts/);
    expect(prompt).toMatch(/take_stored/);
  });

  it('has no wording of the frame era', () => {
    for (const word of ['frame', 'parked', 'locked', 'read_design', 'create_assignment']) expect(prompt.toLowerCase()).not.toContain(word);
    expect(prompt).not.toMatch(/\block\b/i);
    expect(prompt).not.toMatch(/Save saves one workflow/);
  });

  it('follows the 2026-11-23 rules (rev 2): ghosts belong to the draft, each rule said once, no keyboard hints', () => {
    const desc = (n: string) => TOOL_DEFS.find((t) => t.name === n)!.description;
    const all = [prompt, ...TOOL_DEFS.map((t) => t.description)];
    // ghosts live in localStorage with the draft: they survive a reload and a push
    for (const s of all) expect(s).not.toMatch(/page session|reload clears|for this session/i);
    expect(desc('list_ghosts')).toMatch(/reload/);
    // no keyboard hints in any text
    for (const s of all) expect(s).not.toMatch(/Ctrl\+[A-Z]\b/);
    // Start: a never-saved workflow is refused; unsaved edits do not block it
    expect(desc('start')).toMatch(/never pushed/);
    expect(desc('start')).not.toMatch(/never unsaved changes: save first/);
    // Delete: an unknown run state refuses too
    expect(desc('delete_picked')).toMatch(/not known/);
    // one place per rule: the copy rule in copy, Save's free style in save and the prompt's model only
    expect(all.filter((s) => /pastes alone/.test(s))).toHaveLength(1);
    expect(desc('paste')).not.toMatch(/without payloads/);
    expect(desc('set_payload')).not.toMatch(/Save does not check/);
    expect(prompt).not.toMatch(/checks no orchestration rule/);
    expect(prompt).not.toMatch(/not checked on the spot/);
    expect(prompt).not.toMatch(/\bthe the\b/);
  });

  it('names no tool that does not exist (every snake_case word is a tool or an argument of one)', () => {
    const known = new Set<string>(TOOL_DEFS.map((t) => t.name));
    for (const t of TOOL_DEFS) for (const k of Object.keys((t.parameters as { properties?: object }).properties ?? {})) known.add(k);
    const words = new Set(prompt.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []);
    expect([...words].filter((w) => !known.has(w))).toEqual([]);
  });

});
