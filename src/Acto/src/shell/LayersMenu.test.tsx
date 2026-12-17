import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LayersMenu, type LayersMenuProps } from './LayersMenu';

const props = (over: Partial<LayersMenuProps> = {}): LayersMenuProps => ({
  layers: { metrics: false, intervalS: 15 }, available: true, onChange: vi.fn(), ...over,
});
const open = (p = props()) => { render(<LayersMenu {...p} />); fireEvent.click(screen.getByRole('button', { name: /^Layers/ })); return p; };

describe('LayersMenu', () => {
  it('button reads Layers with no count, then Layers · 1 (a pill) and the on look with Metrics on [top bar strip, 12-15]', () => {
    const { rerender } = render(<LayersMenu {...props()} />);
    const off = screen.getByRole('button', { name: 'Layers' });
    expect(off.querySelector('.n')).toBeNull();
    expect(off).not.toHaveClass('on');
    rerender(<LayersMenu {...props({ layers: { metrics: true, intervalS: 15 } })} />);
    const on = screen.getByRole('button', { name: 'Layers · 1' });
    expect(on.querySelector('.n')).toHaveTextContent('1');
    expect(on).toHaveClass('tb-b', 'on');
  });

  it('the Metrics checkbox calls onChange with metrics flipped', () => {
    const p = open();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Metrics' }));
    expect(p.onChange).toHaveBeenCalledWith({ metrics: true, intervalS: 15 });
  });

  it('the Metrics checkbox is disabled with a title when Prometheus is not there', () => {
    open(props({ available: false }));
    const c = screen.getByRole('checkbox', { name: 'Metrics' });
    expect(c).toBeDisabled();
    expect(c.closest('label')).toHaveAttribute('title', 'No Prometheus: Metrics needs PROMETHEUS_URL');
  });

  it('a stored "on" with no Prometheus counts as off but stays enabled, so it can be cleared', () => {
    const p = open(props({ available: false, layers: { metrics: true, intervalS: 15 } }));
    expect(screen.getByRole('button', { name: /^Layers/ })).toHaveAccessibleName('Layers');
    const c = screen.getByRole('checkbox', { name: 'Metrics' });
    expect(c).toBeChecked();
    expect(c).toBeEnabled();
    fireEvent.click(c);
    expect(p.onChange).toHaveBeenCalledWith({ metrics: false, intervalS: 15 });
  });

  it('counts Metrics only once Prometheus is known to be ready', () => {
    render(<LayersMenu {...props({ available: null, layers: { metrics: true, intervalS: 15 } })} />);
    expect(screen.getByRole('button', { name: /^Layers/ })).toHaveAccessibleName('Layers');
  });

  it('stays enabled while readiness is unknown', () => {
    open(props({ available: null }));
    expect(screen.getByRole('checkbox', { name: 'Metrics' })).toBeEnabled();
  });

  it('the interval select offers 5s, 15s, 30s and 60s; changing it calls onChange', () => {
    const p = open();
    const s = screen.getByRole('combobox', { name: 'Poll interval' });
    expect([...(s as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['5s', '15s', '30s', '60s']);
    expect(s).toHaveValue('15');
    fireEvent.change(s, { target: { value: '30' } });
    expect(p.onChange).toHaveBeenCalledWith({ metrics: false, intervalS: 30 });
  });

  it('Esc closes and refocuses the button; click outside closes', () => {
    open();
    expect(screen.getByRole('dialog', { name: 'Layers' })).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: /^Layers/ })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: /^Layers/ }));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Esc is left alone when it belongs to a field outside the menu', () => {
    open();
    const f = document.createElement('input'); document.body.appendChild(f);
    fireEvent.keyDown(f, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    f.remove();
  });

  it('closes on a press anywhere outside, the board too, whose pane stops the press from bubbling [user, 2026-12-17]', () => {
    open();
    const pane = document.createElement('div');
    document.body.appendChild(pane);
    for (const t of ['pointerdown', 'mousedown']) pane.addEventListener(t, (e) => e.stopPropagation());
    fireEvent.pointerDown(pane);
    expect(screen.queryByRole('dialog')).toBeNull();
    pane.remove();
  });
});
