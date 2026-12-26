import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { LazyMotion, domMax } from 'framer-motion';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PhoneDock from '../components/PhoneDock';
import TopNav from '../components/TopNav';
import { useAppMenus } from '../hooks/useAppMenus';
import { useAppNavigation } from '../hooks/useAppNavigation';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const dock = (props: Partial<React.ComponentProps<typeof PhoneDock>> = {}) => {
  const onSelect = vi.fn();
  const onBack = vi.fn();
  render(
    <LazyMotion features={domMax} strict>
      <PhoneDock currentView="home" previousView={null} isDesktop={false} onSelect={onSelect} onBack={null} {...props} />
      <button type="button">page</button>
    </LazyMotion>,
  );
  const track = screen.getByRole('navigation', { name: 'Pages' }).firstElementChild as HTMLElement;
  vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 52));
  return { onSelect, onBack, track };
};

// jsdom's pointer events have no position; a mouse event under the same name does.
const pointer = (target: Element, type: string, clientX: number) =>
  fireEvent(target, new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 }));

describe('PhoneDock', () => {
  it('names every page, marks the open one and opens another when tapped', () => {
    const { onSelect } = dock({ currentView: 'recent-reads' });
    expect(screen.getAllByRole('button').slice(0, 4).map((tab) => tab.textContent)).toEqual([
      'Home',
      'For you',
      'History',
      'Library',
    ]);
    expect(screen.getByRole('button', { name: 'History' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByRole('button', { name: 'Library' }));
    expect(onSelect).toHaveBeenCalledWith('library');
  });

  it('shows a labelled way back only when there is somewhere to go', () => {
    dock();
    expect(screen.queryByText('Back')).toBeNull();
    cleanup();
    const onBack = vi.fn();
    dock({ currentView: 'details', previousView: 'library', onBack });
    const back = screen.getByRole('button', { name: 'Back to Library' });
    expect(back).toHaveTextContent('Back');
    fireEvent.click(back);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('opens the page a sliding finger lets go of, once', () => {
    const { onSelect, track } = dock();
    pointer(track, 'pointerdown', 50);
    pointer(track, 'pointermove', 180);
    pointer(track, 'pointermove', 350);
    expect(onSelect).not.toHaveBeenCalled();
    pointer(track, 'pointerup', 350);
    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    expect(onSelect.mock.calls).toEqual([['library']]);
  });

  it('goes nowhere when the slide is interrupted', () => {
    const { onSelect, track } = dock();
    pointer(track, 'pointerdown', 50);
    pointer(track, 'pointermove', 350);
    expect(screen.getByRole('button', { name: 'Library' })).toHaveAttribute('data-lit', 'true');
    pointer(track, 'pointercancel', 350);
    expect(screen.getByRole('button', { name: 'Home' })).toHaveAttribute('data-lit', 'true');
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe('phone top bar', () => {
  const scrollTo = (top: number) => {
    vi.stubGlobal('scrollY', top);
    fireEvent.scroll(window);
  };
  beforeEach(() => vi.stubGlobal('scrollY', 0));
  afterEach(() => vi.unstubAllGlobals());

  const bar = (tuckAway: boolean) => {
    const navRef = React.createRef<HTMLElement>();
    render(
      <TopNav navRef={navRef} isDesktop={false} tuckAway={tuckAway} pageKey="home">
        <span />
      </TopNav>,
    );
    return () => navRef.current?.dataset.tucked;
  };

  it('moves away while reading down and returns on the way up', () => {
    const tucked = bar(true);
    scrollTo(100);
    scrollTo(160);
    expect(tucked()).toBe('true');
    scrollTo(130);
    expect(tucked()).toBe('false');
  });

  it('stays while something in it is open', () => {
    const tucked = bar(false);
    scrollTo(100);
    scrollTo(300);
    expect(tucked()).toBe('false');
  });
});

describe('menus and history', () => {
  it('closes an open menu on a press elsewhere without pressing what is there', () => {
    const header = document.createElement('header');
    const page = document.createElement('button');
    const pressed = vi.fn();
    page.addEventListener('click', pressed);
    document.body.append(header, page);
    const { result } = renderHook(() => useAppMenus({ current: header }));
    act(() => result.current.setShowProfileMenu(true));
    fireEvent.pointerDown(header);
    expect(result.current.anyMenuOpen).toBe(true);
    fireEvent.pointerDown(page);
    expect(result.current.anyMenuOpen).toBe(false);
    fireEvent.click(page);
    expect(pressed).not.toHaveBeenCalled();
    fireEvent.click(page);
    expect(pressed).toHaveBeenCalledTimes(1);
    header.remove();
    page.remove();
  });

  it('does not add a step to go back through when the open page is chosen again', () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    const push = vi.spyOn(window.history, 'pushState');
    const { result } = renderHook(() => useAppNavigation());
    act(() => result.current.navigate('home'));
    expect(push).not.toHaveBeenCalled();
    act(() => result.current.navigate('library'));
    act(() => result.current.navigate('library'));
    expect(push).toHaveBeenCalledTimes(1);
  });
});
