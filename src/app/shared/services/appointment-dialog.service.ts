import { DestroyRef, Injectable, inject } from '@angular/core';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { take } from 'rxjs';
import { AppointmentDialog } from '../../pages/calendar/dialogs/appointment-dialog/appointment-dialog';
import { AuthService } from '../../core/services/auth.service';
import { AlertService } from '../../core/services/alert.service';
import { PatientRepository } from '../../core/repositories/patient.repository';
import { UserRepository } from '../../core/repositories/user.repository';
import { AppointmentRepository } from '../../core/repositories/appointment.repository';
import { buildAvailabilityFromUser } from '../../core/utils/availability';

export type AppointmentDialogData = Parameters<AppointmentDialog['setData']>[0];
export interface AppointmentDialogOptions {
  prefill?: { date: string; time: string };
  lockedPatientId?: string;
  hideAddPatient?: boolean;
}

/** Opens the single editor in place using the shared responsive panel. */
@Injectable({ providedIn: 'root' })
export class AppointmentDialogService {
  private readonly dialog = inject(MatDialog);
  private readonly auth = inject(AuthService);
  private readonly alert = inject(AlertService);
  private readonly patients = inject(PatientRepository);
  private readonly users = inject(UserRepository);
  private readonly appointments = inject(AppointmentRepository);
  private loading = false;

  open(data: AppointmentDialogData, options: AppointmentDialogOptions = {}): MatDialogRef<AppointmentDialog, boolean> | null {
    const actor = this.auth.currentDoctor;
    const scope = actor?.role === 'doctor' ? actor.uid : actor?.role === 'assistant' ? actor.createdBy :
      !actor ? this.auth.currentPatient?.doctorId : undefined;
    if (!scope || data.selectedDoctorId !== scope || (!actor && !data.patientScheduling) ||
        (data.editingAppointment && data.editingAppointment.doctorId !== scope) ||
        (options.lockedPatientId && !data.allPatients.some(patient => patient.id === options.lockedPatientId && patient.doctorId === scope))) return null;
    const ref = this.dialog.open<AppointmentDialog, unknown, boolean>(AppointmentDialog, {
      width: '400px', disableClose: false, panelClass: 'right-panel',
    });
    ref.componentInstance.setData(data);
    if (options.prefill) ref.componentInstance.setPrefill(options.prefill.date, options.prefill.time);
    if (options.lockedPatientId) ref.componentInstance.lockPatient(options.lockedPatientId);
    if (options.hideAddPatient) ref.componentInstance.hideAddPatient.set(true);
    return ref;
  }

  /** Doctor entry for pages that do not own a calendar instance. */
  async openForDoctor(options: Pick<AppointmentDialogOptions, 'lockedPatientId'> & { origin?: DestroyRef } = {}): Promise<MatDialogRef<AppointmentDialog, boolean> | null> {
    const actor = this.auth.currentDoctor;
    if (this.loading || actor?.role !== 'doctor') return null;
    this.loading = true;
    try {
      const [patients, doctor, appointments] = await Promise.all([
        this.patients.getPatientsByDoctor(actor.uid), this.users.getUser(actor.uid), this.appointments.getAllByDoctor(actor.uid),
      ]);
      if (options.origin?.destroyed || this.auth.currentDoctor?.uid !== actor.uid || this.auth.currentDoctor?.role !== 'doctor') return null;
      const ownPatients = patients.filter(patient => patient.doctorId === actor.uid);
      if (options.lockedPatientId && !ownPatients.some(patient => patient.id === options.lockedPatientId)) {
        this.alert.error({ message: 'Selecciona un paciente asignado a tu consultorio para agendar la consulta.', duration: 5000 });
        return null;
      }
      if (!doctor || doctor.uid !== actor.uid || doctor.role !== 'doctor' || doctor.pending === true || doctor.profileComplete === false) {
        this.alert.error({ message: 'Verifica que tu perfil esté completo antes de agendar una consulta.', duration: 5000 });
        return null;
      }
      const ref = this.open({
        allPatients: ownPatients, selectedDoctorId: actor.uid, editingAppointment: null,
        timeSegmentsByDay: buildAvailabilityFromUser(doctor).timeSegmentsByDay,
        consultationDuration: doctor.consultationDuration ?? 30,
        existingAppointments: appointments.filter(item => !item.disabled && item.status !== 'cancelled'),
        doctorName: doctor.name || actor.name, doctorEmail: doctor.email || actor.email,
      }, options);
      if (ref) {
        const unregister = options.origin?.onDestroy(() => ref.close());
        const updates = this.appointments.watchAppointmentsByDoctor(actor.uid).subscribe({
          next: items => {
            if (this.auth.currentDoctor?.uid !== actor.uid || this.auth.currentDoctor?.role !== 'doctor') { ref.close(); return; }
            ref.componentInstance.setOccupiedSlots([], items.filter(item => !item.disabled && item.status !== 'cancelled'));
          },
          error: () => this.alert.error({ message: 'No fue posible actualizar la disponibilidad. Intenta abrir la consulta nuevamente.', duration: 5000 }),
        });
        ref.afterClosed().pipe(take(1)).subscribe(() => { updates.unsubscribe(); unregister?.(); });
      }
      return ref;
    } catch {
      if (!options.origin?.destroyed && this.auth.currentDoctor?.uid === actor.uid && this.auth.currentDoctor?.role === 'doctor') {
        this.alert.error({ message: 'No fue posible cargar la agenda. Intenta nuevamente.', duration: 5000 });
      }
      return null;
    } finally { this.loading = false; }
  }
}
