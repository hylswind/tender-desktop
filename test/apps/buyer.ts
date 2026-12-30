import { runApp } from "../../src/app/shell.ts";
import { buyerApp } from "../../src/buyer/app.ts";
import { withTestSignIn } from "./sign-in.ts";

runApp(withTestSignIn(buyerApp));
