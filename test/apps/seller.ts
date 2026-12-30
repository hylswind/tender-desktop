import { runApp } from "../../src/app/shell.ts";
import { sellerApp } from "../../src/seller/app.ts";
import { withTestSignIn } from "./sign-in.ts";

runApp(withTestSignIn(sellerApp));
