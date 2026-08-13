import { PolicyTable } from '@/components/PolicyTable';

export default function PolicyPage() {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-fg text-lg font-medium">Policy</h1>
        <p className="text-fg-muted mt-1 max-w-2xl text-sm leading-relaxed">
          These rules are read from <code className="text-fg font-mono">policies/default.yaml</code>{' '}
          and matched against the element an action targets — its role, its accessible name, the
          text around it, the field type, the URL. They never match on the task the user wrote,
          which is what stops a differently phrased prompt from buying a different guarantee.
        </p>
      </div>
      <PolicyTable />
    </div>
  );
}
