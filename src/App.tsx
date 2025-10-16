import { useState } from "react";

const App = () => {
  const [text] = useState(`{
    id: 1,
    name: "John Doe",
    age: 30,
    relations: [
      { id: 2, relation: "spouse" },
      { id: 3, relation: "child" }
    ]
  }`);

  return (
    <div className="flex h-screen bg-gray-50">
      <div className="w-1/3 h-full">
        <div className="h-full p-4 flex flex-col">
          <textarea
            className="flex-1 p-4 font-mono text-sm border rounded-lg"
            value={text}
            placeholder="magic here..."
          />
        </div>
      </div>
      <div className="w-2/3 h-full">
        Your code goes here... show us your magic ✨
      </div>
    </div>
  );
};

export default App;
