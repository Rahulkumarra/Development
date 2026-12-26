
import express from "express";
import dotenv from "dotenv";
import { GoogleGenAI } from "@google/genai";

dotenv.config();

const app = express();
const PORT = 3000;

// Initialize Gemini
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
});

// Middleware
app.use(express.json());
app.use(express.static("public"));

// Test route
app.get("/api/health", (req, res) => {
  res.json({
    status: "success",
    message: "AI Chatbot Server is running!",
  });
});

// AI Chat route
app.post("/api/chat", async (req, res) => {
  try {
    const { message } = req.body;

    if (!message || typeof message !== "string" || !message.trim()) {
      return res.status(400).json({
        error: "Please provide a valid message.",
      });
    }

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents: message,
    });

    res.json({
      reply: response.text,
    });

  } catch (error) {
    console.error("Gemini API Error:", error.message);
    console.error("Error status:", error.status);
    console.error("Full error:", error);

    res.status(500).json({
      error: "Something went wrong while generating response.",
    });
  }
});

// Start server
app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
