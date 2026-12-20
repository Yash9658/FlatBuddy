import { useState } from "react";
import { Flag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/context/auth-context";
import { useToast } from "@/context/toast-context";
import { apiFetch } from "@/lib/api";

type ReportButtonProps = {
  reportedUserId?: string;
  propertyId?: string;
  label?: string;
};

export function ReportButton({ reportedUserId, propertyId, label = "Report" }: ReportButtonProps) {
  const { accessToken } = useAuth();
  const { showToast } = useToast();
  const [isOpen, setIsOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [details, setDetails] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!accessToken) {
      setFeedback("Login to submit a report.");
      showToast({ title: "Login required", description: "Sign in before submitting a report.", variant: "error" });
      return;
    }

    if (reason.trim().length < 3) {
      setFeedback("Enter a brief reason (at least 3 characters).");
      return;
    }

    setIsSubmitting(true);
    setFeedback(null);

    try {
      await apiFetch("/reports", {
        method: "POST",
        token: accessToken,
        body: JSON.stringify({
          reportedUserId,
          propertyId,
          reason: reason.trim(),
          details: details.trim() || undefined,
        }),
      });
      setReason("");
      setDetails("");
      setIsOpen(false);
      setFeedback("Report submitted for admin review.");
      showToast({
        title: "Report submitted",
        description: "Our moderation team will review it shortly.",
        variant: "success",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to submit report.";
      setFeedback(message);
      showToast({ title: "Report failed", description: message, variant: "error" });
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="grid gap-2">
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          setIsOpen((open) => !open);
          setFeedback(null);
        }}
      >
        <Flag className="size-4" />
        {isOpen ? "Cancel report" : label}
      </Button>
      {isOpen ? (
        <form className="grid gap-3 rounded-2xl border border-border bg-muted/30 p-4" onSubmit={handleSubmit}>
          <Input
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Reason (e.g., misleading listing, spam)"
            maxLength={120}
            required
          />
          <Textarea
            value={details}
            onChange={(event) => setDetails(event.target.value)}
            placeholder="Optional details for the admin reviewer"
            maxLength={1000}
          />
          <Button disabled={isSubmitting} type="submit">
            {isSubmitting ? "Submitting..." : "Submit report"}
          </Button>
        </form>
      ) : null}
      {feedback ? <p className="text-xs text-muted-foreground">{feedback}</p> : null}
    </div>
  );
}
