import { ChangeDetectionStrategy, Component, effect, input, output } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';

@Component({
  selector: 'app-inline-alert',
  standalone: true,
  imports: [MatIconModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'status',
    'aria-live': 'polite',
    '[class.inline-alert-error]': "type() === 'error'",
  },
  template: `
    <span>{{ message() }}</span>
    <button type="button" aria-label="Cerrar aviso" (click)="dismissed.emit()">
      <mat-icon>close</mat-icon>
    </button>
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 8px;
      padding: 10px 16px;
      border-radius: 8px;
      background: #bfedfa;
      color: #1d1b20;
      font: 400 14px/20px Roboto, sans-serif;
    }
    :host(.inline-alert-error) { background: #f9dedc; }
    span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      width: 16px;
      height: 16px;
      padding: 0;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: inherit;
      cursor: pointer;
    }
    button:focus-visible { outline: 2px solid #0d6e8f; outline-offset: 2px; }
    mat-icon { width: 16px; height: 16px; font-size: 16px; }
  `,
})
export class InlineAlert {
  readonly message = input.required<string>();
  readonly type = input<'success' | 'error'>('success');
  readonly duration = input(5000);
  /** Change when repeating an identical message to restart its lifetime. */
  readonly revision = input(0);
  readonly dismissed = output<void>();

  constructor() {
    effect(onCleanup => {
      this.message();
      this.type();
      this.revision();
      const duration = this.duration();
      if (duration <= 0) return;
      const timer = setTimeout(() => this.dismissed.emit(), duration);
      onCleanup(() => clearTimeout(timer));
    });
  }
}
