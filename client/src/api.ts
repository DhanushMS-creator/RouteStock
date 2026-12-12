import axios from "axios";

const API_BASE_URL =
  import.meta.env.VITE_API_URL || "/api/v1";

export const api = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
});

api.interceptors.response.use(
  (response) => response,
  (error) =>
    Promise.reject(
      error.response?.data?.message ||
        "Something went wrong. Check the API and database."
    )
);
