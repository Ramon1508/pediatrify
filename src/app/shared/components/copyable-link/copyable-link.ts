import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';

@Component({
  selector: 'app-copyable-link',
  standalone: true,
  imports: [MatButtonModule, MatIconModule, MatTooltipModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="link-label">{{ label() }}</p>
    <div class="link-row">
      <code>{{ link() }}</code>
      <button mat-icon-button type="button" [attr.aria-label]="copyLabel()"
        [matTooltip]="copyLabel()" (click)="copyRequested.emit()">
        <mat-icon>content_copy</mat-icon>
      </button>
    </div>
  `,
  styles: `
    :host { display: block; margin-top: 16px; min-width: 0; }
    .link-label { font: 500 14px/20px Roboto, sans-serif; margin: 0 0 8px; }
    .link-row {
      display: flex;
      align-items: center;
      gap: 8px;
      background: #f5f5f5;
      padding: 8px 12px;
      border-radius: 8px;
    }
    code { flex: 1; min-width: 0; font: 12px/18px monospace; overflow-wrap: anywhere; }
    button { flex-shrink: 0; }
  `,
})
export class CopyableLink {
  readonly link = input.required<string>();
  readonly label = input.required<string>();
  readonly copyLabel = input('Copiar enlace');
  readonly copyRequested = output<void>();
}
