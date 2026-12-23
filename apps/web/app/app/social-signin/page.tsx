import { redirect } from "next/navigation";

/**
 * The path a social button navigates to inside the Android app. The app
 * intercepts the navigation and opens a browser tab, so this page is not loaded
 * there. It exists for the two cases where nothing intercepts: a stray visit in
 * a plain browser, and the app on a self-hosted origin where the handoff is
 * off. Both belong on the login page rather than on a 404.
 */
export default function SocialSigninPage() {
  redirect("/login");
}
