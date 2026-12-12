import { Button, Text, Theme } from "@radix-ui/themes";
import { ArrowUpRight, Sparkles } from "lucide-react";
import {
  BrowserRouter,
  Link,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { creationDesktop } from "../../contracts/creation-desktop";
import { DesktopSignIn } from "./desktop-sign-in";
import { CopyProvider, useCopy } from "./copy";
import { CredentialPage } from "./credential-pages";
import { ChangePasswordPage, RecoveryPage, ResetPage } from "./password-pages";
import { AccountPage, ConsentPage, MissingPage } from "./account-pages";
import { passwordPath, recoveryPaths } from "../../contracts/passwords";

function AccountLayout() {
  const { copy, toggle } = useCopy();
  const location = useLocation();
  return (
    <Theme
      appearance="dark"
      accentColor="amber"
      grayColor="sand"
      radius="medium"
      panelBackground="solid"
    >
      <div className="account-shell">
        <header className="site-header">
          <a className="brand" href="/">
            <span className="brand-mark">
              <Sparkles size={19} strokeWidth={1.8} />
            </span>
            {copy.brand}
            <span className="brand-section">{copy.section}</span>
          </a>
          <Button
            type="button"
            size="2"
            variant="ghost"
            color="gray"
            onClick={toggle}
          >
            {copy.language}
          </Button>
        </header>
        <main>
          <section className="account-panel" key={location.key}>
            <Routes>
              <Route
                path={creationDesktop.errorPath}
                element={
                  new URLSearchParams(location.search).get("error") ===
                  "account_not_linked" ? (
                    <>
                      <Text role="alert">{copy.googleLinkNeeded}</Text>
                      <Button asChild>
                        <Link to="/">{copy.googleLinkAccount}</Link>
                      </Button>
                    </>
                  ) : (
                    <Text role="alert">{copy.desktopDeclined}</Text>
                  )
                }
              />
              <Route
                path={creationDesktop.startPath}
                element={<DesktopSignIn />}
              />
              <Route
                path={creationDesktop.completePath}
                element={<DesktopSignIn complete />}
              />
              <Route path="/" element={<AccountPage />} />
              <Route path="/sign-in" element={<CredentialPage />} />
              <Route path="/sign-up" element={<CredentialPage signup />} />
              <Route path={passwordPath} element={<ChangePasswordPage />} />
              <Route path={recoveryPaths.request} element={<RecoveryPage />} />
              <Route path={recoveryPaths.reset} element={<ResetPage />} />
              <Route path="/consent" element={<ConsentPage />} />
              <Route path="*" element={<MissingPage />} />
            </Routes>
          </section>
        </main>
        <footer className="site-footer">
          <Text size="1" color="gray">
            {copy.securityNote}
          </Text>
          {import.meta.env.VITE_SKILLS_URL && (
            <a href={import.meta.env.VITE_SKILLS_URL}>
              {copy.skills}
              <ArrowUpRight size={13} />
            </a>
          )}
        </footer>
      </div>
    </Theme>
  );
}
export function App() {
  return (
    <CopyProvider>
      <BrowserRouter>
        <AccountLayout />
      </BrowserRouter>
    </CopyProvider>
  );
}
