import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { TectumLogoMark } from '../components/layout/TectumWorkspaceHeader';
import loginBuildingImg from '../assets/login-building.png';
import { Eye, EyeOff } from 'lucide-react';

const Login = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const { login } = useAuth();
  const navigate = useNavigate();

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (loading) return;
    setErrorMessage('');
    setLoading(true);

    try {
      const result = await login(email, password);

      if (result?.success) {
        const user = result.user;

        if (user.is_super_admin === true || user.role === 'super_admin') {
          navigate('/dashboard');
          return;
        }

        if (
          user.is_branch_admin === true ||
          user.is_baranch_admin === true ||
          user.role === 'branch_admin'
        ) {
          navigate('/branch-dashboard');
          return;
        }

        if (user.is_company_admin === true || user.role === 'company_admin') {
          navigate('/company-dashboard');
          return;
        }

        navigate('/employee-dashboard');
      } else if (result?.message) {
        setErrorMessage(result.message);
      }
    } catch (error) {
      console.error('Login error:', error);
      setErrorMessage('Unable to authenticate. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-linear-to-br from-[#edf4fd] via-[#e4effc] to-[#ebf3fd]">
      {/* Top White Header */}
      <header className="h-12 min-h-[48px] bg-white border-b border-[#dbe7f5] px-4 sm:px-6 flex items-center shrink-0">
        <div className="flex items-center gap-2">
          <TectumLogoMark className="w-5 h-5 shrink-0" />
          <span className="text-[16px] font-bold tracking-tight text-[#0f2544] leading-none">
            TectumSME
          </span>
        </div>
      </header>

      {/* Main Pale-Blue Stage */}
      <main className="relative flex-1 flex items-center justify-center lg:justify-end px-4 sm:px-8 lg:px-20 xl:px-28 py-8 overflow-hidden">
        {/* Subtle Architectural Glass Pavilion Illustration (Bottom-Left) */}
        <img
          src={loginBuildingImg}
          alt=""
          aria-hidden="true"
          className="hidden lg:block absolute left-0 bottom-0 w-[490px] xl:w-[580px] h-auto pointer-events-none select-none"
        />

        {/* Sign In Card */}
        <section
          aria-label="Sign in"
          className="relative z-10 w-full max-w-[420px] bg-white border border-[#d6e3f3] rounded-xl shadow-[0_14px_38px_rgba(15,37,68,0.08)] p-7 sm:p-8"
        >
          <h1 className="text-[28px] font-bold tracking-tight text-[#0f2544] leading-tight">
            Sign in
          </h1>
          <p className="text-[13.5px] text-[#5e7491] mt-1">
            Access your TectumSME workspace.
          </p>

          {errorMessage && (
            <div
              role="alert"
              className="mt-4 px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium"
            >
              {errorMessage}
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label
                htmlFor="login-email"
                className="block text-[13px] font-semibold text-[#0f2544] mb-1.5"
              >
                Email address
              </label>
              <input
                id="login-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Enter your email address"
                className="w-full h-10 px-3 bg-white border border-[#c8d8ec] rounded-lg text-[13.5px] text-[#0f2544] placeholder:text-[#7e93ad] focus:border-[#1d6ce0] focus:ring-2 focus:ring-[#1d6ce0]/15 focus:outline-none transition"
              />
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="block text-[13px] font-semibold text-[#0f2544] mb-1.5"
              >
                Password
              </label>
              <div className="relative">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full h-10 pl-3 pr-10 bg-white border border-[#c8d8ec] rounded-lg text-[13.5px] text-[#0f2544] placeholder:text-[#7e93ad] focus:border-[#1d6ce0] focus:ring-2 focus:ring-[#1d6ce0]/15 focus:outline-none transition"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#475d79] hover:text-[#0f2544] rounded transition"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="pt-2">
              <button
                type="submit"
                disabled={loading}
                className="w-full h-10 bg-[#0d5bdf] hover:bg-[#0a4ec4] active:bg-[#0943ab] text-white rounded-lg text-[14px] font-semibold flex items-center justify-center gap-2 shadow-xs transition disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {loading ? (
                  <>
                    <span className="w-4 h-4 border-2 border-white/35 border-t-white rounded-full animate-spin" />
                    <span>Signing in…</span>
                  </>
                ) : (
                  <span>Sign in</span>
                )}
              </button>
            </div>
          </form>
        </section>
      </main>
    </div>
  );
};

export default Login;
