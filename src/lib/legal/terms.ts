import type { LegalDoc } from "./types";

/** KEEP IN SYNC with LICENSE, README and behaviour. Bump `updated` on every change. */
export const TERMS: LegalDoc = {
  title: "Terms of Service",
  updated: "2026-12-14",
  intro:
    "These terms apply to everyone who uses this copy of Command, a team-management app run by your robotics team. By creating an account or signing in you agree to them.",
  sections: [
    {
      heading: "Who provides Command",
      paragraphs: [
        "This copy of Command is operated by your team (\"the Team\"). The software is owned by Alex Radu (\"the Owner\") and is open source under the GNU Affero General Public License v3.0. The Owner does not run your Team's server and does not access your Team's data.",
      ],
    },
    {
      heading: "Your account",
      bullets: [
        "Give accurate information and keep your password private. You are responsible for activity on your account.",
        "Access is approved by the Team. The Team may approve, deny, deactivate or remove accounts.",
        "If you are under 18, use Command only with the permission your Team or school requires. Parent access is by invitation from the student and approval by a Team admin.",
      ],
    },
    {
      heading: "Acceptable use",
      bullets: [
        "Record your own attendance honestly. Do not clock in or out for someone else, or try to bypass check-in codes or time rules.",
        "Do not attempt to access other people's data, disrupt the service, probe for vulnerabilities without permission, or use Command to harass anyone.",
        "The Command software itself is licensed under the GNU AGPL v3.0 (see /license). These terms cover your use of this copy, not your rights to the source code.",
      ],
    },
    {
      heading: "Attendance records",
      paragraphs: [
        "Hours are calculated by the rules in the app, which admins and leads may review, edit, approve or reject. Automatically closed and manually added entries may be adjusted, and time you add yourself only counts once an admin or lead approves it. Overlapping entries may be merged or removed, and admins may permanently delete an entry. Records are for the Team's own use and are provided as is.",
      ],
    },
    {
      heading: "Team shop",
      paragraphs: [
        "If your team turns on its merch shop, an order is a request to the team, not a purchase through Command. Command takes no payment: you pay a mentor in person by the date shown. Items, prices, stock and the text you ask to have printed are the team's responsibility, text you type must be appropriate, and the team may cancel or refuse any order. Printed items made with your text are usually not returnable.",
      ],
    },
    {
      heading: "Notifications",
      paragraphs: [
        "Push notifications are optional and depend on your device and browser. Reminders are a convenience and may be delayed or fail; do not rely on them for anything safety-critical.",
      ],
    },
    {
      heading: "AI assistant access",
      paragraphs: [
        "A Team's admins may turn on a feature that lets an admin connect an AI assistant with read-only access to the Team's records, as described in the Privacy Policy. It is off by default.",
        "An admin who connects an assistant chooses the AI provider and is responsible for that choice: for making sure the Team and, where relevant, its school or organisation and members' parents permit it, for keeping the connection secret private, and for what they do with the answers. Answers from an AI assistant can be wrong; check them against Command before acting on them, especially for decisions about a member.",
      ],
    },
    {
      heading: "Availability",
      paragraphs: [
        "The Team runs Command on its own infrastructure, so availability is not guaranteed.",
      ],
    },
    {
      heading: "Your data",
      paragraphs: [
        "How data is handled is described in the Privacy Policy. You can export your own hours at any time and ask the Team's admins to correct or erase your personal data.",
      ],
    },
    {
      heading: "Disclaimer and liability",
      paragraphs: [
        "Command is provided \"as is\" without warranties of any kind. To the fullest extent permitted by law, neither the Owner nor the Team is liable for indirect or consequential losses arising from use of Command. Nothing in these terms limits liability that cannot legally be limited.",
      ],
    },
    {
      heading: "Changes and contact",
      paragraphs: [
        "These terms may be updated; the date above shows the latest version, and continued use means you accept the update. Questions about your account: your Team's admins. Questions about the software or license: alex@alexradu.co.",
      ],
    },
  ],
};
