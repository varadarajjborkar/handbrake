'use client';

import { AUTONOMY_DESCRIPTIONS, autonomySchema, type Autonomy } from '@handbrake/core/contract';
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Select,
  Textarea,
} from '@handbrake/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { createRun } from '@/lib/api';

const DEFAULT_TARGET = process.env.NEXT_PUBLIC_FIXTURE_URL ?? 'http://localhost:3001';

interface DataRow {
  key: string;
  value: string;
}

export function NewRunForm() {
  const router = useRouter();
  const [task, setTask] = useState(
    'Book 2 tickets for the best reviewed film showing tonight in London, at the 19:00 screening.',
  );
  const [targetUrl, setTargetUrl] = useState(DEFAULT_TARGET);
  const [autonomy, setAutonomy] = useState<Autonomy>('guarded');
  const [rows, setRows] = useState<DataRow[]>([
    { key: 'email', value: 'ada@example.test' },
    { key: 'phone', value: '07700 900123' },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const providedData = Object.fromEntries(
        rows
          .filter((row) => row.key.trim() && row.value.trim())
          .map((row) => [row.key.trim(), row.value]),
      );
      const run = await createRun({
        task: task.trim(),
        targetUrl: targetUrl.trim(),
        autonomy,
        providedData,
      });
      router.push(`/runs/${run.id}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>New run</CardTitle>
      </CardHeader>
      <CardBody>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div>
            <Label htmlFor="task">Task</Label>
            <Textarea
              id="task"
              rows={3}
              value={task}
              maxLength={2000}
              required
              onChange={(event) => setTask(event.target.value)}
            />
          </div>

          <div>
            <Label htmlFor="target">Target URL</Label>
            <Input
              id="target"
              type="url"
              value={targetUrl}
              required
              className="font-mono text-[13px]"
              onChange={(event) => setTargetUrl(event.target.value)}
            />
            <p className="text-fg-faint mt-1.5 text-[11px] leading-relaxed">
              Navigation outside this origin aborts the run. Handbrake targets the bundled fixture,
              not arbitrary sites.
            </p>
          </div>

          <div>
            <Label htmlFor="autonomy">Autonomy</Label>
            <Select
              id="autonomy"
              value={autonomy}
              onChange={(event) => setAutonomy(autonomySchema.parse(event.target.value))}
            >
              {autonomySchema.options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </Select>
            <p className="text-fg-faint mt-1.5 text-[11px] leading-relaxed">
              {AUTONOMY_DESCRIPTIONS[autonomy]}
            </p>
          </div>

          <div>
            <Label htmlFor="data-key-0" hint="the allowlist">
              Provided data
            </Label>
            <div className="flex flex-col gap-2">
              {rows.map((row, index) => (
                <div key={index} className="flex gap-2">
                  <Input
                    id={`data-key-${index}`}
                    aria-label={`Key ${index + 1}`}
                    placeholder="key"
                    value={row.key}
                    className="w-[38%] font-mono text-[13px]"
                    onChange={(event) =>
                      setRows((current) =>
                        current.map((item, position) =>
                          position === index ? { ...item, key: event.target.value } : item,
                        ),
                      )
                    }
                  />
                  <Input
                    aria-label={`Value ${index + 1}`}
                    placeholder="value"
                    value={row.value}
                    className="flex-1 font-mono text-[13px]"
                    onChange={(event) =>
                      setRows((current) =>
                        current.map((item, position) =>
                          position === index ? { ...item, value: event.target.value } : item,
                        ),
                      )
                    }
                  />
                </div>
              ))}
            </div>
            <div className="mt-2 flex items-center gap-3">
              <button
                type="button"
                onClick={() => setRows((current) => [...current, { key: '', value: '' }])}
                className="text-fg-muted hover:text-fg text-[11px] transition-colors duration-150"
              >
                + Add value
              </button>
              {rows.length > 0 ? (
                <button
                  type="button"
                  onClick={() => setRows((current) => current.slice(0, -1))}
                  className="text-fg-faint hover:text-fg-muted text-[11px] transition-colors duration-150"
                >
                  Remove last
                </button>
              ) : null}
            </div>
            {/*
              This is the PII allowlist, stated where it is set. The agent can
              type these values and nothing else -- it cannot invent an email
              address because the checkout form asked for one.
            */}
            <p className="text-fg-faint mt-2 text-[11px] leading-relaxed">
              The only values this run may type into the page. Anything else the agent tries to
              enter is refused in code and recorded as a policy violation.
            </p>
          </div>

          {error ? (
            <p role="alert" className="text-violation text-[13px] leading-relaxed">
              {error}
            </p>
          ) : null}

          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? 'Starting…' : 'Start run'}
          </Button>
        </form>
      </CardBody>
    </Card>
  );
}
