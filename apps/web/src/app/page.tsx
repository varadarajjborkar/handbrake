import { NewRunForm } from '@/components/NewRunForm';
import { RunList } from '@/components/RunList';

export default function DashboardPage() {
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-fg text-lg font-medium">Runs</h1>
        <p className="text-fg-muted mt-1 max-w-2xl text-sm leading-relaxed">
          Every run is verified step by step against a screenshot of the page, and stopped before
          any action the policy marks irreversible.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_400px]">
        <RunList />
        <div className="lg:sticky lg:top-20 lg:self-start">
          <NewRunForm />
        </div>
      </div>
    </div>
  );
}
