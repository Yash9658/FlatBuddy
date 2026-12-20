import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/context/auth-context";
import { getPostAuthRoute } from "@/lib/auth-routing";

export function LoginPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { login, getOAuthUrl, isGoogleOAuthEnabled, isLoading, error, clearError } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGoogleSubmitting, setIsGoogleSubmitting] = useState(false);
  const oauthError = searchParams.get("error");
  const oauthErrorMessage =
    oauthError === "google_auth_failed"
      ? "Google sign-in failed. Please try again."
      : oauthError === "google_state_invalid"
        ? "Google sign-in expired. Please start again."
        : null;

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    clearError();
    setIsSubmitting(true);

    try {
      const currentUser = await login(email, password);
      navigate(getPostAuthRoute(currentUser));
    } catch {
      // AuthContext already captures and displays the error message.
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="page-shell flex min-h-screen items-center justify-center py-12">
      <Card className="w-full max-w-xl">
        <CardHeader>
          <CardTitle>Login to FlatBuddy</CardTitle>
          <CardDescription>Sign in with your email to continue.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <form className="flex flex-col gap-4" onSubmit={handleSubmit}>
            <label className="flex flex-col gap-2 text-sm font-medium">
              Email
              <Input value={email} onChange={(event) => setEmail(event.target.value)} type="email" required />
            </label>
            <label className="flex flex-col gap-2 text-sm font-medium">
              Password
              <Input
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                type="password"
                required
              />
            </label>
            {oauthErrorMessage || error ? <p className="text-sm text-red-600">{oauthErrorMessage ?? error}</p> : null}
            <Button disabled={isSubmitting} type="submit">
              {isSubmitting ? "Signing in..." : "Login"}
            </Button>
          </form>
          <Button
            onClick={() => {
              clearError();
              setIsGoogleSubmitting(true);
              window.location.href = getOAuthUrl();
            }}
            variant="outline"
            disabled={isLoading || isGoogleSubmitting || !isGoogleOAuthEnabled}
          >
            {isLoading || isGoogleSubmitting ? "Starting Google sign-in..." : "Continue with Google"}
          </Button>
          {!isLoading && !isGoogleOAuthEnabled ? (
            <p className="text-sm text-muted-foreground">
              Google sign-in is currently unavailable. Please use email login.
            </p>
          ) : null}
          <div className="rounded-2xl border border-dashed border-border bg-muted/40 p-4 text-sm">
            <p className="font-medium text-foreground">Recruiter / Demo Accounts</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Available when seeded with <code>SEED_DEMO_DATA=true</code> (password:{" "}
              <code>FlatBuddy123!</code>). Note: hosted Render free-tier backends may take ~30–50s to wake up on the
              first request.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  clearError();
                  setEmail("tenant@flatbuddy.dev");
                  setPassword("FlatBuddy123!");
                }}
              >
                Use Demo Tenant
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  clearError();
                  setEmail("landlord@flatbuddy.dev");
                  setPassword("FlatBuddy123!");
                }}
              >
                Use Demo Landlord
              </Button>
            </div>
          </div>
          <p className="text-sm text-muted-foreground">
            New here?{" "}
            <Link className="font-semibold text-primary" to="/register">
              Create an account
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
