import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MatDialog } from '@angular/material/dialog';
import { AlertOverlay } from './alert-overlay';
import { AlertService } from '../../../core/services/alert.service';

describe('AlertOverlay', () => {
  let fixture: ComponentFixture<AlertOverlay>;
  let component: AlertOverlay;
  let alertService: AlertService;
  const panes: HTMLElement[] = [];

  afterEach(() => {
    fixture.destroy();
    panes.splice(0).forEach(pane => pane.remove());
  });

  function openModal() {
    const pane = document.createElement('div');
    pane.className = 'cdk-overlay-pane';
    pane.innerHTML = '<mat-dialog-container><section><div>Contenido</div><mat-dialog-actions>Guardar</mat-dialog-actions></section></mat-dialog-container>';
    document.body.appendChild(pane);
    panes.push(pane);
    return pane;
  }

  async function syncModal() {
    await Promise.resolve();
    fixture.detectChanges();
    await Promise.resolve();
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AlertOverlay, NoopAnimationsModule],
      providers: [
        AlertService,
        { provide: MatDialog, useValue: { open: vi.fn() } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(AlertOverlay);
    component = fixture.componentInstance;
    alertService = TestBed.inject(AlertService);
    fixture.detectChanges();
  });

  it('renders no alerts initially', () => {
    const wrapper = fixture.nativeElement.querySelector('.alerts-wrapper');
    expect(wrapper.children.length).toBe(0);
  });

  it('renders alerts from the service', () => {
    alertService.success({ message: 'Hello' });
    fixture.detectChanges();

    const boxes = fixture.nativeElement.querySelectorAll('.alert-box');
    expect(boxes.length).toBe(1);
    expect(boxes[0].textContent).toContain('Hello');
  });

  it('applies success class for success alerts', () => {
    alertService.success({ message: 'OK' });
    fixture.detectChanges();

    const box = fixture.nativeElement.querySelector('.alert-box');
    expect(box.classList.contains('alert-success')).toBe(true);
    expect(box.classList.contains('alert-error')).toBe(false);
  });

  it('applies error class for error alerts', () => {
    alertService.error({ message: 'Fail' });
    fixture.detectChanges();

    const box = fixture.nativeElement.querySelector('.alert-box');
    expect(box.classList.contains('alert-error')).toBe(true);
  });

  it('dismisses alert on close button click', () => {
    alertService.success({ message: 'Dismiss me' });
    fixture.detectChanges();

    expect(alertService.alerts().length).toBe(1);

    const closeBtn = fixture.nativeElement.querySelector('.alert-close');
    closeBtn.click();
    fixture.detectChanges();

    expect(alertService.alerts().length).toBe(0);
  });

  it('shows title when provided', () => {
    alertService.success({ message: 'Msg', title: 'Title' });
    fixture.detectChanges();

    const titleEl = fixture.nativeElement.querySelector('.alert-title');
    expect(titleEl).toBeTruthy();
    expect(titleEl.textContent).toContain('Title');
  });

  it('renders multiple alerts', () => {
    alertService.error({ message: 'E1' });
    alertService.success({ message: 'S1' });
    fixture.detectChanges();

    const boxes = fixture.nativeElement.querySelectorAll('.alert-box');
    expect(boxes.length).toBe(2);
  });

  it('places service alerts inside any modal before its actions with a working close button', async () => {
    const pane = openModal();
    await syncModal();
    alertService.success({message:'Guardado'});
    fixture.detectChanges();
    const wrapper = pane.querySelector('.modal-alerts')!;
    expect(wrapper.textContent).toContain('Guardado');
    expect(pane.querySelector('mat-dialog-actions')!.previousElementSibling!.contains(wrapper)).toBe(true);
    expect(fixture.nativeElement.querySelector('.alerts-wrapper')).toBeNull();
    (wrapper.querySelector('button[aria-label="Cerrar aviso"]') as HTMLButtonElement).click();
    expect(alertService.alerts()).toHaveLength(0);
  });

  it('targets only the top modal and restores the prior modal and page when dialogs close', async () => {
    const first = openModal(); await syncModal();
    alertService.error({message:'Error'}); fixture.detectChanges();
    const second = openModal(); await syncModal();
    expect(first.querySelector('.alerts-wrapper')).toBeNull();
    expect(second.querySelector('.alert-box')!.textContent).toContain('Error');
    second.remove(); await syncModal();
    expect(first.querySelector('.alert-box')!.textContent).toContain('Error');
    first.remove(); await syncModal();
    expect(fixture.nativeElement.querySelector('.alert-box').textContent).toContain('Error');
    expect(fixture.nativeElement.querySelector('.modal-alerts')).toBeNull();
  });

  it('reattaches when an embedded dialog flow replaces its footer', async () => {
    const pane = openModal(); await syncModal();
    const section = pane.querySelector('section')!;
    section.replaceChildren();
    const actions = document.createElement('mat-dialog-actions');
    section.appendChild(actions);
    await syncModal();
    alertService.success({message:'Nuevo paso'}); fixture.detectChanges();
    expect(pane.querySelector('.modal-alerts')!.textContent).toContain('Nuevo paso');
    expect(actions.previousElementSibling!.querySelector('.modal-alerts')).toBeTruthy();
  });
});
