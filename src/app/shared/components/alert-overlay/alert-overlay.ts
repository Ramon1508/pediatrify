import { Component, inject, signal, ChangeDetectionStrategy, OnDestroy, ViewChild, ElementRef, afterNextRender } from '@angular/core';
import { DomPortal, DomPortalOutlet } from '@angular/cdk/portal';
import { animate, style, transition, trigger } from '@angular/animations';
import { MatIconModule } from '@angular/material/icon';
import { AlertService } from '../../../core/services/alert.service';

@Component({
  selector: 'app-alert-overlay',
  templateUrl: './alert-overlay.html',
  styleUrl: './alert-overlay.scss',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule],
  animations: [
    trigger('fadeSlide', [
      transition(':enter', [
        style({ opacity: 0, transform: 'translateY(16px)' }),
        animate('250ms ease-out', style({ opacity: 1, transform: 'translateY(0)' })),
      ]),
      transition(':leave', [
        animate('200ms ease-in', style({ opacity: 0, transform: 'translateY(16px)' })),
      ]),
    ]),
  ],
})
export class AlertOverlay implements OnDestroy {
  protected alertService = inject(AlertService);
  protected readonly alerts = this.alertService.alerts;
  protected inModal = signal(false);
  @ViewChild('alertsWrapper', { static: true }) private wrapper!: ElementRef<HTMLElement>;
  private outlet: DomPortalOutlet | null = null;
  private modal: Element | null = null;
  private footer: Element | null = null;
  private slot: HTMLElement | null = null;

  private observer: MutationObserver | null = null;

  constructor() {
    this.observer = new MutationObserver(() => this.refreshPanelState());
    this.observer.observe(document.body, { childList: true, subtree: true });
    afterNextRender(() => this.refreshPanelState());
  }

  ngOnDestroy() {
    this.observer?.disconnect();
    this.releaseModal();
  }

  private refreshPanelState(): void {
    if (!this.wrapper) return;
    const dialogs = document.querySelectorAll('.cdk-overlay-pane mat-dialog-container');
    const modal = dialogs.item(dialogs.length - 1);
    const footer = modal?.querySelector('.profile-footer, mat-dialog-actions, .dialog-actions') ?? null;
    if (modal === this.modal && (!modal || (this.slot?.isConnected && footer === this.footer))) return;
    this.releaseModal();
    this.inModal.set(!!modal);
    if (!modal) return;
    this.modal = modal;
    this.footer = footer;
    this.slot = document.createElement('div');
    this.slot.style.flexShrink = '0';
    this.slot.style.width = '100%';
    if (footer) footer.parentNode!.insertBefore(this.slot, footer);
    else (modal.querySelector('.mat-mdc-dialog-surface') ?? modal).appendChild(this.slot);
    this.outlet = new DomPortalOutlet(this.slot);
    this.outlet.attach(new DomPortal(this.wrapper));
  }

  private releaseModal(): void {
    this.outlet?.dispose();
    this.outlet = null;
    this.slot?.remove();
    this.slot = null;
    this.modal = null;
    this.footer = null;
  }
}
