"use client";
import { useActionState } from "react";
import { Sparkles } from "lucide-react";
import { CopyField } from "@/components/copy-field";
import { ActionForm, FormMessage, SubmitButton } from "@/components/form";
import { TextField } from "@/components/form-fields";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { FormState } from "@/lib/form";

type Action = (prev: FormState, fd: FormData) => Promise<FormState>;
export type McpConnection = { id: string; label: string; owner: string; created: string; lastUsed: string | null; working: boolean };

/**
 * Lets an admin connect an AI assistant that can read (never change) the team's data. The connection
 * line holds a secret, so it is shown once, when made; after that a connection can only be removed.
 */
export function McpCard({
  enabled,
  connections,
  sqlNote,
  actions,
}: {
  enabled: boolean;
  connections: McpConnection[];
  /** Why the free-query tool isn't offered on this server, if it isn't. */
  sqlNote: string | null;
  actions: { toggle: Action; create: Action; revoke: Action };
}) {
  const [made, createAction] = useActionState(actions.create, {});
  const command = made.data?.command;
  return (
    <Card id="ai-assistant">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Sparkles className="size-4" aria-hidden />
          AI assistant <Badge tone={enabled ? "success" : "neutral"}>{enabled ? "On" : "Off"}</Badge>
        </CardTitle>
        <CardDescription>Connect an AI assistant such as Claude Code so you can ask questions about your team&apos;s data instead of digging through pages and exports. It can read; it can never change anything.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="rounded-lg border bg-surface p-4 text-sm md:text-[13px]">
          <p className="font-medium">What turning this on means</p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-muted">
            <li>The assistant sees what an admin sees: names, emails, attendance and hours, events, sign-ups, parents&apos; contact details, shop orders and the audit log.</li>
            <li>Whatever it reads is sent to the AI company behind it, under your own account with them. Check that this is allowed for your team and school before you connect one.</li>
            <li>Never included: passwords, sign-in sessions, shared-login passwords and codes, profile photos, or any other secret.</li>
            <li>Every question it asks the server is written to the audit log under your name.</li>
          </ul>
        </div>

        <ActionForm action={actions.toggle} className="space-y-3">
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" name="mcpEnabled" defaultChecked={enabled} className="mt-1 size-4 accent-foreground" />
            <span>
              <span className="font-medium">Allow admins to connect an AI assistant</span>
              <span className="block text-sm md:text-[13px] text-muted">Turn off to cut every connection at once. Connections are kept and work again if you turn it back on.</span>
            </span>
          </label>
          <SubmitButton pendingText="Saving…">Save</SubmitButton>
        </ActionForm>

        {enabled ? (
          <div className="space-y-4 border-t pt-4">
            <div>
              <p className="text-sm font-medium">Connections</p>
              {connections.length === 0 ? (
                <p className="mt-1 text-sm md:text-[13px] text-muted">None yet.</p>
              ) : (
                <ul className="mt-2 divide-y rounded-lg border">
                  {connections.map((c) => (
                    <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                          <span className="truncate">{c.label}</span>
                          {c.working ? null : <Badge tone="warning">Not working: owner isn&apos;t an active admin</Badge>}
                        </p>
                        <p className="text-sm md:text-[13px] text-muted">
                          {c.owner} · made {c.created} · {c.lastUsed ? `last used ${c.lastUsed}` : "not used yet"}
                        </p>
                      </div>
                      <ActionForm action={actions.revoke}>
                        <input type="hidden" name="id" value={c.id} />
                        <SubmitButton variant="ghost" pendingText="Removing…" aria-label={`Remove connection ${c.label}`}>Remove</SubmitButton>
                      </ActionForm>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {command ? (
              <div className="space-y-3 rounded-lg border bg-warning-subtle p-4">
                <p className="text-sm font-medium">Copy this now. It won&apos;t be shown again.</p>
                <CopyField value={command} label="Command to connect Claude Code" />
                <ol className="list-decimal space-y-1 pl-5 text-sm md:text-[13px] text-muted">
                  <li>Paste it into a terminal on the computer where you use Claude Code.</li>
                  <li>Start Claude Code and ask something, like &quot;who is behind on hours this season?&quot;</li>
                  <li>Treat this line like a password. If it gets out, remove the connection here and make a new one.</li>
                </ol>
              </div>
            ) : null}

            <form action={createAction} className="space-y-3">
              <TextField name="label" label="New connection" placeholder="Alex's laptop" help="A name so you can tell your connections apart." maxLength={60} required />
              <SubmitButton variant="secondary" pendingText="Making…">Make a connection</SubmitButton>
              <FormMessage state={made.error ? made : {}} />
            </form>

            {sqlNote ? <p className="text-sm md:text-[13px] text-muted">One tool (free-form database questions) is unavailable on this server because {sqlNote}. Everything else works.</p> : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
