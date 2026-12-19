import { redirect } from "next/navigation";

/** The multi-branch screen is gone: the product is one centre. Old links land on the centre page. */
export default function BranchesRedirect() {
  redirect("/centre");
}
