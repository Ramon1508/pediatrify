// Shared presentation from the original Lilcare email template.
/** Escape dynamic values before inserting them into HTML text or attributes.
 * @param {string} value Dynamic plain text.
 * @return {string} HTML-safe value.
 */
const escape = (value: string) => value.replace(/[&<>"']/g, (char) =>
  ({"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"}[char] as string));

/** Keep the original logo, background, typography, action button and signature in every mail.
 * @param {object} content Server-built content, with dynamic text already escaped.
 * @return {string} Complete HTML, compiled with Functions without a separate runtime asset.
 */
function layout(content: {body: string; link: string; action: string; closing: string}): string {
  return `<div style="font-family: Arial, sans-serif; background-color: #ffffff">
  <div style="background: #0000000d; padding: 16px 122px">
    <div style="background: white; padding: 8px 40px; border-bottom: 2px solid #0d6e8f">
      <img src="https://lilcare-afdf5.web.app/images/Logo.jpg" alt="Lilcare"
        style="width: 40px; height: 40px; vertical-align: middle; margin-right: 8px" />
      <span style="color: #0d6e8f; font-weight: 500; font-size: 22px; line-height: 20px; vertical-align: middle">
        Lilcare
      </span>
    </div>
    <div style="background-image: url('https://lilcare-afdf5.web.app/images/Fondo.svg'); background-repeat: repeat; background-position: center; padding: 40px">
      <div style="color: #49454f; font-size: 16px; line-height: 24px">
        ${content.body}
      </div>
      <div style="width: 100%; text-align: center; padding-top: 24px; padding-bottom: 24px">
        <a href="${escape(content.link)}"
          style="display: inline-block; padding: 10px 16px; background: #0d6e8f; border-radius: 12px; color: white; font-size: 14px; font-weight: 500; line-height: 20px; text-decoration: none">
          ${escape(content.action)}
        </a>
      </div>
      <div style="color: #49454f; font-size: 16px; line-height: 24px">
        ${content.closing}
        <br /><br />
        Si tienes alguna pregunta durante el proceso, no dudes en contactarnos.
        <br /><br />
        Saludos,
        <br />
        <b>Equipo Lilcare</b>
      </div>
    </div>
  </div>
</div>`;
}

/** Invitation uses the same presentation for Doctor, Assistant and Administrator accounts.
 * @param {object} invitation Validated stored invitation, never caller-provided HTML.
 * @return {string} Branded invitation with its protected one-use link.
 */
export function invitationEmailTemplate(invitation: {
  name: string; inviterName: string; role: "doctor" | "assistant" | "admin"; link: string;
}): string {
  const doctorContent = `Has sido invitado a crear tu cuenta para comenzar a utilizar Lilcare.
    <br /><br />
    Con Lilcare podrás gestionar sencillamente la atención de tus pacientes, incluyendo:
    <br /><br />
    <ul style="margin-top: 0">
      <li><b>Agendar y administrar</b> consultas con tus pacientes.</li>
      <li><b>Dar seguimiento</b> a sus citas y evolución.</li>
      <li><b>Agregar asistentes o personal de apoyo</b> para que puedan ayudarte a gestionar y agendar las consultas.</li>
    </ul>
    Además, tus pacientes podrán agendar sus consultas, así como revisar las recetas y recomendaciones correspondientes a su última consulta.`;
  const otherContent = invitation.role === "assistant" ?
    "Has sido invitado como asistente a Lilcare. Podrás ayudar al Doctor a gestionar su agenda, agendar consultas y registrar pacientes." :
    "Has sido invitado como administrador a Lilcare. Completa tu registro para acceder a las herramientas de administración de la plataforma.";
  return layout({
    body: `<p>Hola, ${escape(invitation.name)}.</p>
      <p>${escape(invitation.inviterName || "El equipo Lilcare")} te invita a formar parte de <b>Lilcare</b>.</p>
      ${invitation.role === "doctor" ? doctorContent : otherContent}`,
    link: invitation.link,
    action: "Crear mi cuenta",
    closing: invitation.role === "doctor" ?
      "Una vez que completes el registro, podrás acceder a las herramientas disponibles para organizar tu práctica y mejorar la experiencia de atención para tus pacientes." :
      "Una vez que completes el registro, podrás iniciar sesión y acceder a las herramientas disponibles para tu cuenta.",
  });
}

/** Access email retains current saved contacts and the server-decrypted password.
 * @param {object} access Authorized patient access assembled by the server.
 * @return {string} Branded patient access email, without credentials in the URL.
 */
export function patientAccessEmailTemplate(access: {
  patientName: string; doctorName: string; emails: string[]; password: string;
}): string {
  return layout({
    body: `<p>Acceso para <b>${escape(access.patientName)}</b>, consultorio de ${escape(access.doctorName)}.</p>
      <p>Utiliza cualquiera de los correos guardados y la contraseña de acceso del paciente:</p>
      <ul style="margin-top: 0">
        ${access.emails.map((email) => `<li><b>Correo:</b> ${escape(email)}</li>`).join("")}
        <li><b>Contraseña:</b> <strong>${escape(access.password)}</strong></li>
      </ul>
      <p>En Lilcare podrás consultar las citas, recetas y recomendaciones disponibles para tu familia.</p>`,
    link: "https://lilcare.com.mx/patient-login",
    action: "Acceder a Lilcare",
    closing: "Conserva tus datos de acceso para volver a consultar la información del paciente.",
  });
}

/** Password recovery shares the original presentation without including the reset code elsewhere.
 * @param {string} link Server-generated password reset link.
 * @return {string} Branded recovery email.
 */
export function passwordResetEmailTemplate(link: string): string {
  return layout({
    body: "Hemos recibido una solicitud para restablecer la contraseña de tu cuenta en Lilcare. Si fuiste tú, puedes hacerlo haciendo clic en el siguiente botón:",
    link,
    action: "Restablecer mi contraseña",
    closing: "Si tú no realizaste esta solicitud, puedes ignorar este correo de forma segura. Tu contraseña seguirá siendo la misma.",
  });
}
