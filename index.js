// ---------------------- IMPORTS ----------------------
import { GoogleGenAI } from "@google/genai"; // ✅ corrected name
import { exec } from "child_process";
import { promisify } from "util";
import os from "os";
import dotenv from "dotenv";
import fs from "fs/promises";
import fsSync from "fs";
import express from "express";
import cors from "cors";
import path from "path";
import archiver from "archiver";

dotenv.config();
const platform = os.platform();
const asyncExecute = promisify(exec);
const History = [];
const ai = new GoogleGenAI({ apiKey: process.env.GOOGLE_API_KEY });

// ---------------------- TOOL ----------------------
async function executeCommand({ command, filePath, content }) {
  try {
    if (filePath && content) {
      await fs.writeFile(filePath, content, "utf-8");
      return `✅ Successfully wrote to ${filePath}`;
    }
    if (command) {
      const { stdout, stderr } = await asyncExecute(command);
      if (stderr) return `Error: ${stderr}`;
      return `Success: ${stdout || "Command executed"}`;
    }
    return "⚠️ No command or filePath/content provided.";
  } catch (error) {
    return `Error: ${error}`;
  }
}

const executeCommandDeclaration = {
  name: "executeCommand",
  description: "Execute a shell command OR write content to a file.",
  parameters: {
    type: "OBJECT",
    properties: {
      command: { type: "STRING" },
      filePath: { type: "STRING" },
      content: { type: "STRING" }
    },
    required: []
  }
};

const availableTools = { executeCommand };

// ---------------------- AGENT ----------------------
async function runAgent(userProblem, projectPath) {
  History.push({ role: "user", parts: [{ text: userProblem }] });

  while (true) {
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: History,
      config: {
        systemInstruction: `
          You are a website builder expert.
          Current OS: ${platform}
          Task: Create files in folder: ${projectPath}
          Use executeCommand with filePath + content to create files
        `,
      },
      tools: [{ functionDeclarations: [executeCommandDeclaration] }],
    });

    if (response.functionCalls && response.functionCalls.length > 0) {
      const { name, args } = response.functionCalls[0];
      if (args.filePath) args.filePath = path.join(projectPath, args.filePath);
      const result = await availableTools[name](args);

      const functionResponsePart = { name, response: { result } };
      History.push({ role: "model", parts: [{ functionCall: response.functionCalls[0] }] });
      History.push({ role: "user", parts: [{ functionResponse: functionResponsePart }] });
    } else {
      const resultText = response.response?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      History.push({ role: "model", parts: [{ text: resultText }] });
      console.log(resultText);
      break;
    }
  }
}

// ---------------------- ZIP UTILITY ----------------------
function zipFolder(folderPath, zipPath) {
  return new Promise((resolve, reject) => {
    const output = fsSync.createWriteStream(zipPath);
    const archive = archiver("zip", { zlib: { level: 9 } });

    output.on("close", () => resolve());
    archive.on("error", err => reject(err));

    archive.pipe(output);
    archive.directory(folderPath, false);
    archive.finalize();
  });
}

// ---------------------- SERVER ----------------------
const app = express();
app.use(cors({ origin: ["http://127.0.0.1:5500", "http://localhost:5500"] }));
app.use(express.json());

const port = 3000;

// Ensure base projects folder exists
const baseProjectsPath = path.join(process.cwd(), "projects");
fs.mkdir(baseProjectsPath, { recursive: true });

app.post("/build", async (req, res) => {
  const { description } = req.body;
  if (!description) return res.status(400).send({ error: "Description is required" });

  try {
    const projectName = `website-${Date.now()}`;
    const projectPath = path.join(process.cwd(), "projects", projectName);
    await fs.mkdir(projectPath, { recursive: true });

    // Generate files
    await runAgent(description, projectPath);

    // Create zip file
    const zipPath = path.join(process.cwd(), "projects", `${projectName}.zip`);
    await zipFolder(projectPath, zipPath);

    console.log(`Project ready: ${zipPath}`);

    // Instead of sending file directly, send JSON with download URL
    res.json({ downloadUrl: `http://localhost:3000/download/${projectName}.zip` });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

// Serve downloads
app.get("/download/:file", (req, res) => {
  const file = req.params.file;
  const filePath = path.join(process.cwd(), "projects", file);
  res.download(filePath);
});


app.listen(port, () => {
  console.log(`Server running at http://localhost:${port}`);
});
