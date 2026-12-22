import { useEffect, useState } from 'react';
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip,
  Legend,
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
} from 'recharts';
import { api } from '../api.js';
import { formatPaiseINR } from '../utils/money.js';
import { Spinner, EmptyState, ErrorBanner } from './ui.jsx';

const PALETTE = ['#818cf8', '#34d399', '#fbbf24', '#f87171', '#38bdf8', '#c084fc', '#2dd4bf', '#fb923c'];

const rupeeTick = (value) => `₹${(value / 100).toLocaleString('en-IN')}`;
const rupeeTooltip = (value, name) => [formatPaiseINR(value), name];

export default function AnalyticsTab({ groupId }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    api(`/groups/${groupId}/analytics`)
      .then((d) => {
        if (!cancelled) setData(d);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [groupId]);

  if (error) return <ErrorBanner message={error} />;
  if (!data) return <Spinner />;

  if (data.expense_count === 0) {
    return <EmptyState title="Nothing to analyze yet" hint="Add expenses and the charts will light up." />;
  }

  const memberData = data.member_stats.map((s) => ({ ...s, name: s.name }));

  return (
    <section>
      <div className="kpi-row">
        <div className="kpi">
          <span className="kpi-label">Total spend</span>
          <span className="kpi-value">{formatPaiseINR(data.total_spend_paise)}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Expenses</span>
          <span className="kpi-value">{data.expense_count}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Timezone</span>
          <span className="kpi-value kpi-small">{data.timezone}</span>
        </div>
      </div>

      <div className="chart-grid">
        <div className="chart-card">
          <h3>Category breakdown</h3>
          <ResponsiveContainer width="100%" height={280}>
            <PieChart>
              <Pie
                data={data.category_breakdown}
                dataKey="total_paise"
                nameKey="category"
                innerRadius={60}
                outerRadius={100}
                paddingAngle={2}
              >
                {data.category_breakdown.map((entry, i) => (
                  <Cell key={entry.category} fill={PALETTE[i % PALETTE.length]} />
                ))}
              </Pie>
              <Tooltip formatter={rupeeTooltip} />
              <Legend />
            </PieChart>
          </ResponsiveContainer>
        </div>

        <div className="chart-card">
          <h3>Monthly trend</h3>
          <ResponsiveContainer width="100%" height={280}>
            <LineChart data={data.monthly_trend} margin={{ top: 10, right: 20, bottom: 0, left: 10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis dataKey="month" stroke="var(--text-muted)" />
              <YAxis tickFormatter={rupeeTick} stroke="var(--text-muted)" width={90} />
              <Tooltip formatter={rupeeTooltip} />
              <Line type="monotone" dataKey="total_paise" name="Spend" stroke="#818cf8" strokeWidth={2} dot />
            </LineChart>
          </ResponsiveContainer>
        </div>

        <div className="chart-card span-2">
          <h3>Paid vs share per member</h3>
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={memberData} margin={{ top: 10, right: 20, bottom: 0, left: 10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis dataKey="name" stroke="var(--text-muted)" />
              <YAxis tickFormatter={rupeeTick} stroke="var(--text-muted)" width={90} />
              <Tooltip formatter={rupeeTooltip} cursor={{ fill: 'var(--hover)' }} />
              <Legend />
              <Bar dataKey="paid_paise" name="Paid" fill="#34d399" radius={[4, 4, 0, 0]} />
              <Bar dataKey="share_paise" name="Share" fill="#fbbf24" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </section>
  );
}
