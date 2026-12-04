import { TestBed } from '@angular/core/testing';
import { InlineAlert } from './inline-alert';

describe('InlineAlert', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { TestBed.resetTestingModule(); vi.useRealTimers(); });

  function setup(duration = 2000) {
    const fixture = TestBed.createComponent(InlineAlert);
    fixture.componentRef.setInput('message', 'Copiado al portapapeles');
    fixture.componentRef.setInput('duration', duration);
    const dismissed = vi.fn();
    fixture.componentInstance.dismissed.subscribe(dismissed);
    fixture.detectChanges();
    return { fixture, dismissed };
  }

  it('expires at the configured duration', () => {
    const { dismissed } = setup();
    vi.advanceTimersByTime(1999);
    expect(dismissed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(dismissed).toHaveBeenCalledOnce();
  });

  it('offers an accessible close button', () => {
    const { fixture, dismissed } = setup();
    fixture.nativeElement.querySelector('button[aria-label="Cerrar aviso"]').click();
    expect(dismissed).toHaveBeenCalledOnce();
  });

  it('restarts the timer when the same message is repeated', () => {
    const { fixture, dismissed } = setup();
    vi.advanceTimersByTime(1500);
    fixture.componentRef.setInput('revision', 1);
    fixture.detectChanges();
    vi.advanceTimersByTime(500);
    expect(dismissed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1500);
    expect(dismissed).toHaveBeenCalledOnce();
  });

  it('cleans up the timer when removed with its modal', () => {
    const { fixture, dismissed } = setup();
    fixture.destroy();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5000);
    expect(dismissed).not.toHaveBeenCalled();
  });

  it('supports error formatting and a persistent duration', () => {
    const { fixture, dismissed } = setup(0);
    fixture.componentRef.setInput('type', 'error');
    fixture.detectChanges();
    expect(fixture.nativeElement.classList.contains('inline-alert-error')).toBe(true);
    vi.advanceTimersByTime(10000);
    expect(dismissed).not.toHaveBeenCalled();
  });
});
