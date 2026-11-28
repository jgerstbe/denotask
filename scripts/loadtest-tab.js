// Function to generate a random string
function generateRandomString(length) {
  let result = '';
  const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < length; i++) {
    result += characters.charAt(Math.floor(Math.random() * characters.length));
  }
  return result;
}

// Function to send a GET request and check for the 'name' query parameter
async function sendRequestAndCheckResponse(nameValue) {
  const url = `http://hello-tab.denotask.localhost:4505/?name=${
    encodeURIComponent(
      nameValue,
    )
  }`;
  const startTime = performance.now(); // Start timer
  try {
    const response = await fetch(url);
    const data = await response.text(); // Assuming the response is text
    const endTime = performance.now(); // End timer
    const runtime = endTime - startTime;
    if (data.includes(encodeURIComponent(nameValue))) {
      console.log(
        `Success: Response for ${nameValue} contains the 'name' query parameter. Runtime: ${runtime} ms.`,
      );
    } else {
      console.log(
        `Failure: Response for ${nameValue} does not contain the 'name' query parameter. Runtime: ${runtime} ms.`,
      );
    }
  } catch (error) {
    console.error(
      `Error occurred while sending request for ${nameValue}:`,
      error,
    );
  }
}

// Send 10 requests in parallel
const promises = [];
for (let i = 0; i < 50; i++) {
  const randomName = generateRandomString(5); // Generate a random string of length 5
  promises.push(sendRequestAndCheckResponse(randomName));
}

Promise.all(promises)
  .then(() => {
    console.log('All requests completed.');
  })
  .catch((error) => {
    console.error('An error occurred during the execution of requests:', error);
  });
