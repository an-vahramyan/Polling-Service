import express from "express";
import pollsRouter from "./routes/polls.routes";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";

const app = express();
app.use(express.json());

app.get("/health", (req, res) => {
  res.status(200).json({
    status: "ok",
    message: "Polling service is running",
  });
});

app.use("/polls", pollsRouter);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
