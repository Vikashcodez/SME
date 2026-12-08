import { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import CrmModal from '../components/CrmModal';
import TectumGatewayLanding from '../components/dashboard/TectumGatewayLanding';
import TectumBreadcrumb from '../components/layout/TectumBreadcrumb';
import TectumFooter from '../components/layout/TectumFooter';
import toast from 'react-hot-toast';
import {
  Clock,
  Calendar,
  CheckCircle2,
  User,
  Play,
  Square,
  Coffee,
  CheckSquare,
  Plus,
  Trash2,
  Copy,
  FileText,
  ArrowRight
} from 'lucide-react';

const EmployeeDashboard = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const isOverview = searchParams.get('view') === 'overview';

  const [clockedIn, setClockedIn] = useState(true);
  const [onBreak, setOnBreak] = useState(false);
  const [shiftSeconds, setShiftSeconds] = useState(0);
  const [punchLog, setPunchLog] = useState([
    { type: 'in', time: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }), label: 'Session Started' }
  ]);

  const storageKey = `tectum_emp_tasks_${user?.employee_id || 'default'}`;
  const [tasks, setTasks] = useState(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [newTaskTitle, setNewTaskTitle] = useState('');

  const [showLeaveModal, setShowLeaveModal] = useState(false);
  const [leaveType, setLeaveType] = useState('Casual Leave');
  const [leaveStartDate, setLeaveStartDate] = useState('');
  const [leaveEndDate, setLeaveEndDate] = useState('');
  const [leaveReason, setLeaveReason] = useState('');

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(tasks));
    } catch {
      // ignore storage errors
    }
  }, [tasks, storageKey]);

  useEffect(() => {
    if (!clockedIn || onBreak) return;
    const interval = setInterval(() => setShiftSeconds((prev) => prev + 1), 1000);
    return () => clearInterval(interval);
  }, [clockedIn, onBreak]);

  const formatShiftTime = (totalSec) => {
    const hours = Math.floor(totalSec / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const seconds = totalSec % 60;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  };

  const handlePunchToggle = () => {
    const timeNow = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    if (clockedIn) {
      setClockedIn(false);
      setOnBreak(false);
      setPunchLog((prev) => [...prev, { type: 'out', time: timeNow, label: 'Shift Clock-Out' }]);
      toast.success(`Clocked out at ${timeNow}`);
    } else {
      setClockedIn(true);
      setPunchLog((prev) => [...prev, { type: 'in', time: timeNow, label: 'Shift Clock-In' }]);
      toast.success(`Clocked in at ${timeNow}`);
    }
  };

  const handleBreakToggle = () => {
    const timeNow = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    if (onBreak) {
      setOnBreak(false);
      setPunchLog((prev) => [...prev, { type: 'break_end', time: timeNow, label: 'Resumed Work' }]);
      toast.success(`Resumed at ${timeNow}`);
    } else {
      setOnBreak(true);
      setPunchLog((prev) => [...prev, { type: 'break_start', time: timeNow, label: 'Break Started' }]);
      toast('Break started');
    }
  };

  const handleAddTask = (e) => {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    setTasks((prev) => [
      { id: Date.now(), title: newTaskTitle.trim(), completed: false, createdAt: new Date().toLocaleDateString('en-IN') },
      ...prev
    ]);
    setNewTaskTitle('');
  };

  const handleApplyLeave = (e) => {
    e.preventDefault();
    if (!leaveStartDate || !leaveEndDate) {
      toast.error('Please select start and end dates');
      return;
    }
    toast.success(`Leave request for ${leaveType} submitted!`);
    setShowLeaveModal(false);
    setLeaveReason('');
  };

  const completedCount = tasks.filter((t) => t.completed).length;

  if (!isOverview) {
    return <TectumGatewayLanding subtitle={user?.department || user?.company_name || 'Staff Desk'} />;
  }

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-4 space-y-4">
      <TectumBreadcrumb section="Transactions" current="My Workspace" />
      <div className="tectum-universal-page space-y-4">
      {/* Light Blue & White Top Desk Header */}
      <div className="crm-card px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-[#e0f2fe] border border-[#bae6fd] text-[#0369a1] flex items-center justify-center font-bold text-base shrink-0">
            {user?.first_name?.charAt(0)?.toUpperCase() || 'E'}
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-sm sm:text-base font-bold text-slate-900">
                {user?.first_name ? `${user.first_name} ${user.last_name || ''}`.trim() : 'Staff Member'}
              </h1>
              {user?.employee_code && (
                <span className="px-2 py-0.5 rounded bg-[#f0f7ff] border border-[#bae6fd] text-[#0369a1] font-mono text-[10.5px] font-bold">
                  {user.employee_code}
                </span>
              )}
              {user?.role && (
                <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10.5px] font-semibold">
                  {user.role}
                </span>
              )}
            </div>
            <p className="text-[11.5px] text-slate-500 mt-0.5">
              {user?.company_name || 'Enterprise Account'} · {user?.department || 'Operations Desk'}
            </p>
          </div>
        </div>

        {/* Compact Shift Timer Controls */}
        <div className="flex flex-wrap items-center gap-2 bg-[#f0f7ff] border border-[#bae6fd] rounded-lg px-3 py-2">
          <div className="pr-2 border-r border-[#bae6fd]">
            <div className="text-[10px] font-bold uppercase text-[#0369a1]">Session Timer</div>
            <div className="font-mono text-sm font-bold text-slate-900 tabular-nums">
              {formatShiftTime(shiftSeconds)}
            </div>
          </div>

          <button
            type="button"
            onClick={handlePunchToggle}
            className={`px-2.5 py-1.5 rounded-md text-xs font-semibold inline-flex items-center gap-1 transition ${
              clockedIn ? 'bg-rose-600 hover:bg-rose-700 text-white' : 'bg-[#0284c7] hover:bg-[#0369a1] text-white'
            }`}
          >
            {clockedIn ? <Square className="w-3 h-3 fill-current" /> : <Play className="w-3 h-3 fill-current" />}
            <span>{clockedIn ? 'Clock Out' : 'Clock In'}</span>
          </button>

          {clockedIn && (
            <button
              type="button"
              onClick={handleBreakToggle}
              className="btn-secondary py-1.5 px-2.5 text-xs"
            >
              <Coffee className="w-3.5 h-3.5 text-[#0284c7]" />
              <span>{onBreak ? 'Resume' : 'Break'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowLeaveModal(true)}
            className="btn-secondary py-1.5 px-2.5 text-xs"
          >
            <Calendar className="w-3.5 h-3.5 text-[#0284c7]" />
            <span>Apply Leave</span>
          </button>
        </div>
      </div>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        {/* Left 8 Cols: Action Checklist + Session Log */}
        <div className="lg:col-span-8 space-y-3">
          <div id="tasks" className="crm-card p-3.5">
            <div className="flex items-center justify-between mb-2.5">
              <div className="flex items-center gap-2">
                <CheckSquare className="w-4 h-4 text-[#0284c7]" />
                <h2 className="text-xs sm:text-sm font-bold text-slate-900">Personal Work Checklist</h2>
              </div>
              <span className="text-[11px] font-semibold text-[#0369a1] bg-[#f0f7ff] border border-[#bae6fd] px-2 py-0.5 rounded">
                {completedCount} / {tasks.length} Done
              </span>
            </div>

            <form onSubmit={handleAddTask} className="flex gap-2 mb-3">
              <input
                type="text"
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="Add a work note or action item..."
                className="input-field flex-1"
              />
              <button type="submit" className="btn-primary px-3 text-xs shrink-0">
                <Plus className="w-3.5 h-3.5" /> Add
              </button>
            </form>

            {tasks.length === 0 ? (
              <p className="text-xs text-slate-400 py-4 text-center bg-[#f8fafd] rounded border border-dashed border-slate-200">
                No tasks added yet. Add your personal checklist items above.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-md overflow-hidden">
                {tasks.map((task) => (
                  <div key={task.id} className="px-3 py-2 flex items-center justify-between gap-2 bg-white hover:bg-[#f8fbff]">
                    <button
                      type="button"
                      onClick={() =>
                        setTasks((prev) =>
                          prev.map((t) => (t.id === task.id ? { ...t, completed: !t.completed } : t))
                        )
                      }
                      className="flex items-center gap-2.5 text-left flex-1 min-w-0"
                    >
                      <span
                        className={`w-4 h-4 rounded flex items-center justify-center shrink-0 border ${
                          task.completed
                            ? 'bg-[#0284c7] border-[#0284c7] text-white'
                            : 'border-slate-300 bg-white'
                        }`}
                      >
                        {task.completed && <CheckCircle2 className="w-3 h-3" />}
                      </span>
                      <span
                        className={`text-xs truncate ${
                          task.completed ? 'line-through text-slate-400' : 'text-slate-800 font-medium'
                        }`}
                      >
                        {task.title}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setTasks((prev) => prev.filter((t) => t.id !== task.id))}
                      className="text-slate-400 hover:text-rose-600 p-1"
                      title="Delete"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div id="attendance" className="crm-card p-3.5">
            <div className="flex items-center gap-2 mb-2.5">
              <Clock className="w-4 h-4 text-[#0284c7]" />
              <h2 className="text-xs sm:text-sm font-bold text-slate-900">Today&apos;s Session Log</h2>
            </div>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-md">
              {punchLog.map((log, idx) => (
                <div key={idx} className="px-3 py-2 flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2.5">
                    <span className="px-1.5 py-0.5 rounded bg-[#f0f7ff] border border-[#bae6fd] text-[#0369a1] font-mono text-[10px] font-bold">
                      {log.type === 'in' ? 'IN' : log.type === 'out' ? 'OUT' : 'BRK'}
                    </span>
                    <span className="font-medium text-slate-800">{log.label}</span>
                  </div>
                  <span className="font-mono text-slate-600">{log.time}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right 4 Cols: Personnel Profile & Payroll Shortcut */}
        <div className="lg:col-span-4 space-y-3">
          <div id="profile" className="crm-card p-3.5 space-y-2.5">
            <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
              <User className="w-4 h-4 text-[#0284c7]" />
              <h2 className="text-xs sm:text-sm font-bold text-slate-900">Personnel Profile</h2>
            </div>

            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between p-2 rounded bg-[#f8fafd] border border-slate-100">
                <div className="min-w-0">
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">Email</span>
                  <span className="font-medium text-slate-800 truncate block">{user?.email || '—'}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(user?.email || '');
                    toast.success('Email copied!');
                  }}
                  className="text-slate-400 hover:text-[#0284c7] p-1"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="p-2 rounded bg-[#f8fafd] border border-slate-100">
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">Department</span>
                  <span className="font-semibold text-slate-800 truncate block">
                    {user?.department || 'General'}
                  </span>
                </div>
                <div className="p-2 rounded bg-[#f8fafd] border border-slate-100">
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">Designation</span>
                  <span className="font-semibold text-slate-800 truncate block">
                    {user?.role || 'Staff'}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => navigate('/employee/compliance')}
            className="w-full crm-card p-3.5 flex items-center justify-between hover:border-[#bae6fd] hover:bg-[#f8fbff] transition text-left"
          >
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-md bg-[#f0f7ff] border border-[#bae6fd] text-[#0284c7] flex items-center justify-center">
                <FileText className="w-4 h-4" />
              </div>
              <div>
                <div className="text-xs font-bold text-slate-900">Payroll &amp; Statutory Compliance</div>
                <div className="text-[11px] text-slate-500">View TDS, Form-16 &amp; deductions</div>
              </div>
            </div>
            <ArrowRight className="w-4 h-4 text-slate-400" />
          </button>
        </div>
      </div>

      {/* Leave Application Modal */}
      <CrmModal
        isOpen={showLeaveModal}
        onClose={() => setShowLeaveModal(false)}
        size="sm"
        icon={Calendar}
        title="Apply for Leave"
        subtitle="Submit leave request to reporting manager"
        footer={
          <>
            <button type="button" onClick={() => setShowLeaveModal(false)} className="btn-secondary">
              Cancel
            </button>
            <button type="submit" form="emp-leave-form" className="btn-primary">
              Submit Request
            </button>
          </>
        }
      >
        <form id="emp-leave-form" onSubmit={handleApplyLeave} className="space-y-3">
          <div>
            <label className="input-label">Leave Type</label>
            <select
              value={leaveType}
              onChange={(e) => setLeaveType(e.target.value)}
              className="input-field"
            >
              <option value="Casual Leave">Casual Leave (CL)</option>
              <option value="Sick Leave">Sick / Medical Leave (SL)</option>
              <option value="Paid Annual Leave">Paid Annual Leave (PL)</option>
              <option value="Compensatory Off">Compensatory Off (Comp-Off)</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="input-label">Start Date *</label>
              <input
                type="date"
                required
                value={leaveStartDate}
                onChange={(e) => setLeaveStartDate(e.target.value)}
                className="input-field"
              />
            </div>
            <div>
              <label className="input-label">End Date *</label>
              <input
                type="date"
                required
                value={leaveEndDate}
                onChange={(e) => setLeaveEndDate(e.target.value)}
                className="input-field"
              />
            </div>
          </div>
          <div>
            <label className="input-label">Reason *</label>
            <textarea
              rows={3}
              required
              value={leaveReason}
              onChange={(e) => setLeaveReason(e.target.value)}
              placeholder="Briefly state reason for leave..."
              className="input-field resize-none"
            />
          </div>
        </form>
      </CrmModal>
      </div>
      <TectumFooter
        hints={[
          { keys: ['Alt+G'], label: 'Gateway switcher' },
          { keys: ['P'], label: 'Payroll & Form-16' },
          { keys: ['Esc'], label: 'Back' }
        ]}
        rightContent={
          <button
            type="button"
            onClick={() => navigate('/employee-dashboard')}
            className="text-xs font-semibold text-[#0b5ed7] hover:underline"
          >
            Gateway
          </button>
        }
      />
    </div>
  );
};

export default EmployeeDashboard;
