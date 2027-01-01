import { Route, Routes } from "react-router-dom";
import { AppShell } from "./components/AppShell";
import { Guards } from "./components/Guards";
import CoursePage from "./pages/CoursePage";
import { Billing, BillingReturn } from "./pages/Billing";
import { CertificateView, MyCertificates } from "./pages/Certificates";
import LessonPage from "./pages/LessonPage";
import SetupGuide from "./pages/SetupGuide";
import Utility from "./pages/Utility";
import CompleteProfile from "./pages/CompleteProfile";
import Dashboard from "./pages/Dashboard";
import ForgotPassword from "./pages/ForgotPassword";
import Login from "./pages/Login";
import { LegalPlaceholder, NotFound } from "./pages/Placeholders";
import Signup from "./pages/Signup";
import VerifyEmail from "./pages/VerifyEmail";

export default function App() {
  return (
    <Routes>
      <Route element={<Guards.PublicOnly />}>
        <Route path="/login" element={<Login />} />
        <Route path="/signup" element={<Signup />} />
        <Route path="/verify" element={<VerifyEmail />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
      </Route>

      <Route path="/complete-profile" element={<CompleteProfile />} />

      <Route element={<Guards.RequireLearner />}>
        <Route element={<AppShell />}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/utility" element={<Utility />} />
          <Route path="/courses/:slug" element={<CoursePage />} />
          <Route path="/courses/:slug/setup" element={<SetupGuide />} />
          <Route path="/courses/:slug/lessons/:lessonId" element={<LessonPage />} />
          <Route path="/certificates" element={<MyCertificates />} />
          <Route path="/certificates/:code" element={<CertificateView />} />
          <Route path="/billing" element={<Billing />} />
          <Route path="/billing/return" element={<BillingReturn />} />
        </Route>
      </Route>

      <Route path="/terms" element={<LegalPlaceholder title="Terms of Service" />} />
      <Route path="/privacy" element={<LegalPlaceholder title="Privacy Policy" />} />
      <Route path="/conduct" element={<LegalPlaceholder title="Community code of conduct" />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
